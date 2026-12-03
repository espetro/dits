import { expect, test } from "@playwright/test";
import { DI_URL } from "./harness/env";
import { interviewPage } from "./harness/pom";
import { acpBrain, applySeed } from "./harness/seed";

// e2e: the browser-level ACP golden path — the overhaul doc's definition of
// done, adapted to typed input for headlessness. The page runs the ACP
// driver (browser audio + server brain); the fake ACP agent echoes. The
// server's own ws-level path is covered by acp-bridge.spec.ts; this spec
// proves the SPA selects the driver and renders the round trip.
//
// Scenarios live in specs/acp-browser.spec.md.

test.describe("acp browser golden path", () => {
  test("typed turn through the ACP driver streams an agent reply into the transcript", async ({
    page,
    request,
  }, testInfo) => {
    const health = await (await request.get("/api/health")).json();
    if (!health.acp) test.skip(true, "server started without an ACP agent");
    void testInfo;

    await applySeed(page, acpBrain());
    const interview = interviewPage(page);
    const id = await interview.start();

    // The kickoff (scenario prompt) opens the conversation: the fake agent's
    // echo of the prompt lands in the transcript without a user turn. The
    // prompt is the scenario brief (preset + knobs), so match its head.
    await expect(page.getByText("echo: run a realistic").first()).toBeVisible({
      timeout: 15_000,
    });

    // One typed user turn through the ACP driver.
    await interview.say("tell me about state management");
    await expect(page.getByText("echo: tell me about state management").first()).toBeVisible({
      timeout: 15_000,
    });

    // Both turns persisted server-side. The kickoff echo carries the full
    // brief (preset + tone/difficulty knobs), so match on its head.
    const turns = (await (await request.get(`/v1/sessions/${id}/turns`)).json()) as {
      speaker: string;
      text: string;
    }[];
    expect(
      turns.some(
        (t) => t.speaker === "agent" && t.text.startsWith("echo: run a realistic job interview"),
      ),
    ).toBe(true);
    expect(turns).toContainEqual(
      expect.objectContaining({ speaker: "user", text: "tell me about state management" }),
    );
    expect(turns).toContainEqual(
      expect.objectContaining({ speaker: "agent", text: "echo: tell me about state management" }),
    );
  });
});

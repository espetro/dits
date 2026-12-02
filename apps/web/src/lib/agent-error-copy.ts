interface AgentErrorCopyInput {
  code: string;
  cause: string;
  route?: string;
  checks: readonly string[];
  guardrail: string;
}

/**
 * Client-side structured handoff copy until `buildAgentPrompt` lands in
 * @di/shared. Never include transcripts, provider keys, or secret values.
 */
export function buildLocalAgentPrompt({
  code,
  cause,
  route,
  checks,
  guardrail,
}: AgentErrorCopyInput): string {
  const context = [
    `app di web`,
    `time ${new Date().toISOString()}`,
    route ? `route ${route}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const ordered = checks.map((check, index) => `${index + 1}. ${check}`).join("\n");
  return `di error ${code}\n${cause}\n\nContext: ${context}\n\nPlease check, in order:\n${ordered}\n\n${guardrail}`;
}

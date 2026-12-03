import { FormattedMessage, useIntl } from "react-intl";
import { Label } from "./vendor/label";
import { RadioGroupItem } from "./vendor/radio-group";
import { TOOL_REGISTRY } from "../lib/tools/registry";
import type { SessionTools } from "@di/shared";

/** One setup scenario: narrative + goal checklist + toolset preview. */
export interface Scenario {
  id: string;
  /** react-intl key for the interviewer instructions (custom has none) */
  promptKey?: string;
  /** number of localized `setup.scenario.<id>.goalN` lines rendered */
  goalCount: number;
  /** toolset seeded into session.tools on start */
  tools: SessionTools;
}

/**
 * Revision 3 setup row. The radio itself is visually hidden; the label owns
 * the full-row hit target while the page paints one sliding selection well.
 */
export function ScenarioCard({ scenario, index }: { scenario: Scenario; index: number }) {
  const intl = useIntl();
  const { id } = scenario;
  const titleId = `scenario-${id}-title`;
  const descId = `scenario-${id}-desc`;
  return (
    <div className="scenario-row relative z-10 rounded-[18px]">
      <Label className="grid h-full cursor-pointer grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-[18px] px-4 leading-normal font-normal peer-focus-visible:ring-2 peer-focus-visible:ring-salmon/40 md:px-5">
        <RadioGroupItem
          value={id}
          aria-labelledby={titleId}
          aria-describedby={descId}
          className="peer sr-only"
        />
        <span className="font-mono text-xs text-muted-ink">
          {String(index + 1).padStart(2, "0")}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-body text-xl font-medium tracking-[-0.025em] text-ink md:text-2xl">
            <span id={titleId}>
              <FormattedMessage id={`setup.preset.${id}`} />
            </span>
          </span>
          <span id={descId} className="mt-0.5 block truncate text-sm text-muted-ink">
            <FormattedMessage id={`setup.scenario.${id}.narrative`} />
          </span>
          {scenario.goalCount > 0 ? (
            <span className="peer sr-only">
              {Array.from({ length: scenario.goalCount }, (_, i) => (
                <FormattedMessage key={i} id={`setup.scenario.${id}.goal${i + 1}`} />
              ))}
            </span>
          ) : null}
        </span>
        <span className="flex items-center gap-3">
          <span className="hidden items-center gap-1.5 md:flex" aria-hidden="true">
            {Object.keys(scenario.tools).map((toolId) => {
              const spec = TOOL_REGISTRY[toolId];
              if (!spec) return null;
              const Icon = spec.icon;
              return (
                <span
                  key={toolId}
                  title={intl.formatMessage({ id: spec.labelKey })}
                  className="inline-flex size-6 items-center justify-center rounded-full bg-surface/70 ring-1 ring-line"
                >
                  <Icon className="size-3 text-muted-ink" aria-hidden="true" />
                </span>
              );
            })}
          </span>
          <span className="size-2.5 rounded-full bg-salmon opacity-0 transition-all duration-300 peer-data-[state=checked]:opacity-100" />
        </span>
      </Label>
    </div>
  );
}

import { FormattedMessage, useIntl } from "react-intl";
import { Label } from "./vendor/label";
import { RadioGroupItem } from "./vendor/radio-group";
import { TOOL_REGISTRY } from "../lib/tools/registry";
import type { SessionTools } from "@di/shared";

/** One setup scenario: narrative + goal checklist + toolset preview. */
export interface Scenario {
  id: string;
  /** react-intl key resolved into the shared prompt textarea (custom has none) */
  promptKey?: string;
  /** number of localized `setup.scenario.<id>.goalN` lines rendered */
  goalCount: number;
  /** toolset seeded into session.tools on start */
  tools: SessionTools;
}

/**
 * Revision 3 scenario row. The label wraps the RadioGroupItem so the whole
 * row selects; starting is owned by the setup page's single forward CTA.
 */
export function ScenarioCard({ scenario }: { scenario: Scenario }) {
  const intl = useIntl();
  const { id } = scenario;
  const titleId = `scenario-${id}-title`;
  const descId = `scenario-${id}-desc`;
  return (
    <div className="rounded-[14px] border border-line bg-surface transition-all duration-300 ease-out-expo hover:border-muted-ink/35 has-[[data-state=checked]]:border-salmon has-[[data-state=checked]]:shadow-[0_0_0_1px_var(--color-salmon)]">
      <Label className="flex cursor-pointer items-start gap-4 p-4 leading-normal font-normal md:p-5">
        <RadioGroupItem
          value={id}
          aria-labelledby={titleId}
          aria-describedby={descId}
          className="mt-1 shrink-0"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-3">
            <h3 id={titleId} className="font-body text-lg font-medium tracking-[-0.02em] text-ink">
              <FormattedMessage id={`setup.preset.${id}`} />
            </h3>
            <span className="flex shrink-0 items-center gap-1.5 pt-1">
              {Object.keys(scenario.tools).map((toolId) => {
                const spec = TOOL_REGISTRY[toolId];
                if (!spec) return null;
                const Icon = spec.icon;
                return (
                  <span
                    key={toolId}
                    title={intl.formatMessage({ id: spec.labelKey })}
                    className="inline-flex size-6 items-center justify-center rounded-full bg-elevated"
                  >
                    <Icon className="size-3 text-muted-ink" aria-hidden="true" />
                  </span>
                );
              })}
            </span>
          </span>
          <p id={descId} className="mt-1 text-sm leading-relaxed text-muted-ink">
            <FormattedMessage id={`setup.scenario.${id}.narrative`} />
          </p>
          {scenario.goalCount > 0 && (
            <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-normal text-soft">
              {Array.from({ length: scenario.goalCount }, (_, i) => (
                <li key={i} className="flex items-center gap-1.5">
                  <span className="size-1 shrink-0 rounded-full bg-salmon" aria-hidden="true" />
                  <FormattedMessage id={`setup.scenario.${id}.goal${i + 1}`} />
                </li>
              ))}
            </ul>
          )}
        </span>
      </Label>
    </div>
  );
}

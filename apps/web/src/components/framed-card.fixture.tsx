import { FramedCard } from "./framed-card";

export const basic = () => (
  <div className="grid min-h-screen place-items-center bg-ground p-10">
    <FramedCard className="w-full max-w-md p-8">
      <h2 className="text-2xl font-medium tracking-[-0.03em]">Rehearse the conversation</h2>
      <p className="mt-3 text-sm leading-relaxed text-muted-ink">
        A raised surface inside a recessed frame.
      </p>
    </FramedCard>
  </div>
);

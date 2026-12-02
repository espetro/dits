import { Orb } from "./orb";

export const idle = () => (
  <div className="grid min-h-screen place-items-center bg-ground">
    <Orb state="idle" />
  </div>
);

export const listening = () => (
  <div className="grid min-h-screen place-items-center bg-night">
    <Orb state="listening" />
  </div>
);

export const speaking = () => (
  <div className="grid min-h-screen place-items-center bg-night">
    <Orb state="speaking" />
  </div>
);

export const muted = () => (
  <div className="grid min-h-screen place-items-center bg-night">
    <Orb state="muted" />
  </div>
);

export const dim = () => (
  <div className="grid min-h-screen place-items-center bg-ground">
    <Orb state="dim" size={104} />
  </div>
);

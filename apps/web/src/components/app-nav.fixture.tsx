import { AppNav } from "./app-nav";

export const light = () => (
  <div className="min-h-screen bg-ground">
    <AppNav />
  </div>
);

export const dark = () => (
  <div className="min-h-screen bg-night">
    <AppNav dark />
  </div>
);

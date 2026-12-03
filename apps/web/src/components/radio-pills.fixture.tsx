import { useState } from "react";
import { RadioPill, RadioPills } from "./radio-pills";

const ToneFixture = () => {
  const [value, setValue] = useState("warm");
  return (
    <div className="min-h-screen bg-cream p-10">
      <RadioPills value={value} onValueChange={setValue} aria-label="tone">
        <RadioPill value="warm">warm</RadioPill>
        <RadioPill value="direct">direct</RadioPill>
        <RadioPill value="adversarial">adversarial</RadioPill>
      </RadioPills>
    </div>
  );
};

export default ToneFixture;

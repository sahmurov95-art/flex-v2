import { useState } from "react";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconChart, IconFolder, IconImage, IconMic, IconSparkle, IconVideo } from "./ui-Icons";

const KEY = "flex.onboarded.v1";
export const needsOnboarding = () => {
  try {
    return !localStorage.getItem(KEY);
  } catch {
    return false;
  }
};

/** Three short cards shown once on a device after the first sign-in. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const { t, user } = useApp();
  const [i, setI] = useState(0);
  const steps = [
    {
      title: t("ob1Title", { name: user?.name ? `, ${user.name.split(" ")[0]}` : "" }),
      text: t("ob1Text"),
      icons: [IconSparkle, IconChart],
    },
    { title: t("ob2Title"), text: t("ob2Text"), icons: [IconImage, IconVideo, IconMic] },
    { title: t("ob3Title"), text: t("ob3Text"), icons: [IconFolder] },
  ];
  const finish = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* ignore */
    }
    onDone();
  };
  const s = steps[i];
  return (
    <div className="sheet-backdrop ob-backdrop">
      <div className="sheet ob" role="dialog" aria-modal="true">
        <div className="ob-visual">
          {i === 0 ? <FlexMark size={56} glow /> : s.icons.map((I, k) => <span key={k} className="ob-ico"><I size={26} /></span>)}
        </div>
        <h2 className="ob-title">{s.title}</h2>
        <p className="ob-text">{s.text}</p>
        <div className="ob-dots">
          {steps.map((_, k) => (
            <span key={k} className={k === i ? "on" : ""} />
          ))}
        </div>
        <div className="ob-actions">
          <button className="btn btn-ghost" onClick={finish}>
            {t("obSkip")}
          </button>
          <button className="btn btn-primary" onClick={() => (i < steps.length - 1 ? setI(i + 1) : finish())}>
            {i < steps.length - 1 ? t("obNext") : t("obStart")}
          </button>
        </div>
      </div>
    </div>
  );
}

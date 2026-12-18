import { Smartphone, X } from "lucide-react";
import { useState } from "react";
import { Button, cx } from "../../components";
import styles from "./Checklist.module.css";
import { FLAG, readFlag, useDevice, writeFlag } from "./hooks";
import { manualInstallSteps, useInstall } from "./install";

/**
 * "Add to your home screen": installed apps keep their on-device data longer. Hidden once installed or dismissed.
 * Exported for the Deals screen as well as the first check's "no deals today" ending.
 */
export function InstallNudgeCard({ className }: { className?: string }) {
  const { installed, install, platform } = useInstall();
  const device = useDevice();
  const [dismissed, setDismissed] = useState(() => readFlag(FLAG.installDismissed) === "1");
  const [manual, setManual] = useState(false);
  if (installed || dismissed) return null;

  const dismiss = () => {
    writeFlag(FLAG.installDismissed, "1");
    setDismissed(true);
  };
  return (
    <aside className={cx(styles.homecard, className)} aria-label="Add to your home screen">
      <span className={styles.hci} aria-hidden="true">
        <Smartphone />
      </span>
      <div>
        <button
          type="button"
          className={styles.hcLink}
          onClick={() => void install().then((r) => r === "manual" && setManual(true))}
        >
          Add to your home screen
        </button>
        <span>{manual ? manualInstallSteps(platform) : `Your books live on this ${device}. This helps keep them there.`}</span>
      </div>
      <Button variant="ghost" size="sm" iconOnly aria-label="Dismiss" icon={<X aria-hidden="true" />} onClick={dismiss} />
    </aside>
  );
}

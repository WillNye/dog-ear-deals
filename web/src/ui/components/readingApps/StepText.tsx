import { Fragment } from "react";
import styles from "./StepText.module.css";

function Bold({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/).map((bit, i) => (i % 2 ? <b key={i}>{bit}</b> : bit))}</>;
}

/**
 * One export step: "Open Goodreads → **My Books** → **Import and export**." with bold labels and drawn arrows. Each
 * arrow stays on the line of the label after it, so a path never breaks as "→" / "Export". Screen readers hear "then".
 */
export function StepText({ step }: { step: string }) {
  const [first, ...rest] = step.split(" → ");
  return (
    <>
      <Bold text={first} />
      {rest.map((part, i) => (
        <Fragment key={i}>
          {" "}
          <span className={styles.nw}>
            <span className={styles.ar}>
              <span aria-hidden="true">→</span>
              <span className="visually-hidden">then</span>
            </span>{" "}
            <Bold text={part} />
          </span>
        </Fragment>
      ))}
    </>
  );
}

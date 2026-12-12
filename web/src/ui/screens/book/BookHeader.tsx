import * as ToggleGroup from "@radix-ui/react-toggle-group";
import { BookOpen, CircleCheck, Eye, EyeOff, FileUp, Headphones, Heart, LoaderCircle, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { RETAILER_LABEL } from "../../../core/codes";
import type { BookDetail, ConcreteFormat } from "../../../engine/api";
import { Button, Cover, cx } from "../../components";
import foldStyles from "../../components/Fold/Fold.module.css";
import styles from "./BookScreen.module.css";
import { formatNoun, formatTitle, joinNames, ownedGroups } from "./prices";

export interface BookHeaderProps {
  detail: BookDetail;
  muted: boolean;
  /** A qualifying price exists: the cover gets the tangerine fold, as everywhere else in the app. */
  onDeal: boolean;
  titleLevel: 1 | 2;
  /** The format the switch shows: the requested one while it loads, so the tap lands at once. */
  selectedFormat: ConcreteFormat;
  /** The selected format is still loading. */
  formatLoading: boolean;
  /** The last Stop watching / Watch again didn't save. */
  muteFailed: boolean;
  onFormatChange: (f: ConcreteFormat) => void;
  /** The parent ignores repeat presses while a change is saving (a disabled button would drop keyboard focus). */
  onToggleMute: () => void;
}

const FORMATS: ConcreteFormat[] = ["audiobook", "ebook"];

export function BookHeader({ detail, muted, onDeal, titleLevel, selectedFormat, formatLoading, muteFailed, onFormatChange, onToggleMute }: BookHeaderProps) {
  const Title = titleLevel === 1 ? "h1" : "h2";
  const originsId = useId();
  const owned = ownedGroups(detail);
  const ownedFormats = new Set(owned.map((g) => g.format));
  // The owned note wins: prices for a format the reader owns aren't watched, so there's no Stop watching to offer.
  const shownOwned = ownedFormats.has(detail.format);
  const other: ConcreteFormat = detail.format === "ebook" ? "audiobook" : "ebook";
  return (
    <header className={styles.head}>
      <div className={styles.hd}>
        <div className={cx(styles.cv, onDeal && styles.cvOn)}>
          <Cover title={detail.title} author={detail.authors} imageUrl={detail.imageUrl} className={styles.cover} />
          {onDeal && <span aria-hidden="true" className={cx(foldStyles.flap, styles.cvFlap)} />}
        </div>
        <div className={styles.hdText}>
          <Title className={styles.title}>{detail.title}</Title>
          <p className={styles.by}>{detail.authors}</p>
        </div>
      </div>

      <ToggleGroup.Root
        type="single"
        value={selectedFormat}
        onValueChange={(v) => {
          if (v) onFormatChange(v as ConcreteFormat);
        }}
        aria-label="Format"
        className={styles.fseg}
      >
        {FORMATS.map((f) => (
          <ToggleGroup.Item key={f} value={f} className={styles.fitem} aria-busy={(formatLoading && f === selectedFormat) || undefined}>
            {formatLoading && f === selectedFormat ? (
              <LoaderCircle aria-hidden="true" className={styles.spin} />
            ) : f === "audiobook" ? (
              <Headphones aria-hidden="true" />
            ) : (
              <BookOpen aria-hidden="true" />
            )}
            {formatTitle(f)}
            {ownedFormats.has(f) && <small className={styles.ownedTag}>Owned</small>}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>

      {owned.map((g) => (
        <p key={g.format} className={styles.own}>
          <CircleCheck aria-hidden="true" />
          <span>
            You own the {formatNoun(g.format)} on <b>{joinNames(g.retailers.map((r) => RETAILER_LABEL[r]))}</b>
          </span>
        </p>
      ))}

      {detail.origins.length > 0 && (
        <div className={styles.catstrip}>
          <span className={styles.csHead} id={originsId}>
            On your lists
          </span>
          <ul className={styles.csBody} aria-labelledby={originsId}>
            {detail.origins.map((o) => (
              <li key={o.origin} className={styles.csItem}>
                {o.kind === "export" ? <FileUp aria-hidden="true" /> : <Heart aria-hidden="true" />}
                <span>{o.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {shownOwned ? (
        <div className={cx(styles.watch, styles.watchOff, styles.watchOwned)}>
          <span className={styles.watchIcon} aria-hidden="true">
            <EyeOff />
          </span>
          <span className={styles.watchText}>
            <b>Not watching the {formatNoun(detail.format)}</b>
            <span>We don't watch prices for a format you already own.</span>
          </span>
          <Button size="sm" onClick={() => onFormatChange(other)} className={styles.watchBtn}>
            See {formatNoun(other)} prices
          </Button>
        </div>
      ) : (
        <div className={cx(styles.watch, muted && styles.watchOff)}>
          <span className={styles.watchIcon} aria-hidden="true">
            {muted ? <EyeOff /> : <Eye />}
          </span>
          <span className={styles.watchText} aria-live="polite">
            <b>{muted ? "Not watching" : "Watching"}</b>
            <span>{muted ? "It won't show in your deals. History is always kept." : "History is always kept"}</span>
          </span>
          <Button
            size="sm"
            icon={muted ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
            onClick={onToggleMute}
            className={styles.watchBtn}
          >
            {muted ? "Watch again" : "Stop watching"}
          </Button>
          <p className={styles.watchErr} role="status">
            {muteFailed && (
              <>
                <TriangleAlert aria-hidden="true" />
                That didn't save. Try again.
              </>
            )}
          </p>
        </div>
      )}
    </header>
  );
}

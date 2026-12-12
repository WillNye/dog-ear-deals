import { ArrowUpDown, ArrowUpRight, BellOff, FileUp, Plus, RefreshCw } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import {
  Badge,
  BookCard,
  BookCollection,
  BrandMark,
  Button,
  Card,
  CheckCard,
  Chip,
  Cover,
  DueDateCard,
  EmptyState,
  ErrorCard,
  FilterMenu,
  Fold,
  FormatChip,
  LinkButton,
  Perforation,
  ProgressBar,
  RunPill,
  SearchField,
  Segmented,
  Sheet,
  Skeleton,
  Stamp,
  Stepper,
  Switch,
  Toast,
  ToastProvider,
  useToast,
  Wordmark,
  type RenderMode,
} from "../components";
import { useThemePref, type ThemePref } from "../theme";
import { fakeFetch, makeFakeBooks, type FakeBook } from "./fakeBooks";
import styles from "./Gallery.module.css";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function DealFoot({ where, also }: { where: string; also: string }) {
  return (
    <>
      <span>
        on <b>{where}</b> · also: {also}
      </span>
      <Button variant="ghost" size="sm" iconOnly aria-label="Mute" icon={<BellOff aria-hidden="true" />} />
      <Button variant="tint" size="sm" iconAfter={<ArrowUpRight aria-hidden="true" />}>
        View
      </Button>
    </>
  );
}

const SWATCHES: Array<[string, string]> = [
  ["Bone", "--paper"],
  ["Surface", "--surface"],
  ["Sunk", "--sunk"],
  ["Ink blue", "--text"],
  ["Tangerine", "--accent"],
  ["Ember", "--ember"],
  ["Peach", "--accent-soft"],
  ["Flap", "--flap"],
  ["Butter", "--butter"],
  ["Mint", "--mint"],
  ["Ink tint", "--ink-soft"],
  ["Green", "--ok"],
];

function ToastDemo() {
  const toast = useToast();
  return (
    <Button
      variant="line"
      onClick={() =>
        toast.show({ message: "Removed “Goodreads · book club”", action: { label: "Undo", onAction: () => {} } })
      }
    >
      Show toast
    </Button>
  );
}

/** Every component, once per theme column. State is local to the column. */
function Showcase({ theme }: { theme: "light" | "dark" }) {
  const [mode, setMode] = useState("all");
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [discount, setDiscount] = useState(50);
  const [q, setQ] = useState("");
  const [format, setFormat] = useState("");
  const [retailers, setRetailers] = useState<string[]>(["kobo"]);
  const [sources, setSources] = useState({ csv: true, audible: true, kindle: false });
  const [sheet, setSheet] = useState(false);

  return (
    <div className={styles.column} data-theme={theme}>
      <h2 className={styles.columnTitle}>{theme === "light" ? "Light" : "Dark"}</h2>

      <Section title="Brand">
        <div className={styles.row}>
          <Wordmark />
          <BrandMark size={40} />
        </div>
      </Section>

      <Section title="Fold · rest → lift → new → active">
        <div className={`${styles.row} ${styles.foldRow}`}>
          <figure>
            <Fold size={0} className={styles.foldDemo} />
            <figcaption>rest</figcaption>
          </figure>
          <figure>
            <Fold size={12} lift className={styles.foldDemo} />
            <figcaption>lift 120ms</figcaption>
          </figure>
          <figure>
            <Fold size={24} flapColor="var(--accent)" animateIn className={styles.foldDemo} />
            <figcaption>new 280ms</figcaption>
          </figure>
          <figure>
            <Fold size={24} className={styles.foldDemo} />
            <figcaption>active</figcaption>
          </figure>
        </div>
      </Section>

      <Section title="Buttons">
        <div className={styles.stack}>
          <div className={styles.row}>
            <Button variant="primary" icon={<RefreshCw aria-hidden="true" />}>
              Check for deals
            </Button>
            <Button>Mute</Button>
            <Button variant="tint">Details</Button>
            <Button variant="line" size="sm">
              View deal
            </Button>
          </div>
          <div className={styles.row}>
            <Button variant="primary" size="sm" icon={<Plus aria-hidden="true" />}>
              Add books
            </Button>
            <Button variant="ghost" size="sm">
              See all active
            </Button>
            <Button variant="danger" size="sm">
              Remove list
            </Button>
            <Button variant="line" size="sm" iconOnly aria-label="Sort" icon={<ArrowUpDown aria-hidden="true" />} />
            <Button disabled size="sm">
              Disabled
            </Button>
          </div>
          <Button variant="primary" size="lg" block iconAfter={<ArrowUpRight aria-hidden="true" />}>
            View deal on Libro.fm
          </Button>
          <LinkButton
            href="https://example.com"
            variant="line"
            size="sm"
            iconAfter={<ArrowUpRight aria-hidden="true" />}
          >
            External link
          </LinkButton>
        </div>
      </Section>

      <Section title="Book card · tangerine fold = new, bone fold = active">
        <div className={styles.stack} style={{ alignItems: "stretch", gap: 14 }}>
          <BookCard
            mode="card"
            fold="new"
            bookKey="lighthouse"
            title="The Lighthouse Cartographer"
            authors="Mara Ellison"
            format="audiobook"
            badges={<Badge kind="new" />}
            price={{ amount: "$4.99", list: "$17.99", discount: "72% off" }}
            footer={<DealFoot where="Libro.fm" also="Audible $7.49" />}
          />
          <BookCard
            mode="card"
            fold="active"
            bookKey="orchard"
            title="The Quiet Orchard"
            authors={["Hana Sato", "Iris Calder-Montgomery"]}
            format="ebook"
            badges={<Badge kind="lowest" />}
            price={{ amount: "£6.30", original: "$7.99", list: "$14.99", discount: "47% off" }}
            footer={<DealFoot where="Kobo" also="Kindle $8.49" />}
          />
          <BookCard
            mode="card"
            title="A Very Long Title That Keeps Going Well Past the Second Line of the Card"
            authors="Wishlist book · no deal"
            format="audiobook"
            meta="On your StoryGraph and Goodreads lists"
          />
          <div className={styles.gridDemo}>
            <BookCard
              mode="grid"
              fold="new"
              bookKey="salt"
              title="Salt & Static"
              authors="J. R. Whitlock"
              format="audiobook"
              price={{ amount: "$3.99", list: "$19.95", discount: "80% off" }}
            />
            <BookCard mode="grid" title="Hollow Crown of Winter" authors="Callum Reyes" format="ebook" />
            <BookCard
              mode="grid"
              muted
              title="Notes from the Last Ferry"
              authors="Priya Raman"
              format="audiobook"
              meta="Muted"
            />
          </div>
          <BookCard
            mode="list"
            fold="active"
            bookKey="map"
            title="A Small Map of Everything"
            authors="Teo Okafor"
            format="ebook"
            price={{ amount: "$1.99", list: "$14.99" }}
          />
          <Card flap="none">A plain card with no fold.</Card>
        </div>
      </Section>

      <Section title="Format chips · badges">
        <div className={styles.row}>
          <FormatChip format="audiobook" />
          <FormatChip format="ebook" />
          <Badge kind="new" />
          <Badge kind="lowest" />
          <Badge kind="justNow" />
          <Badge kind="count" count={8} label="8 deals" />
          <Badge kind="count" count={4} size="md" />
          <Badge kind="count" count={12} size="sm" />
        </div>
      </Section>

      <Section title="Stamps">
        <div className={styles.row} style={{ gap: 16 }}>
          <Stamp kind="discount">72% off</Stamp>
          <Stamp kind="best" />
          <Stamp kind="connected" />
          <Stamp kind="added" />
          <Stamp kind="imported" date="2 Dec 2026" />
          <Stamp kind="replaced" date="Just now" />
          <Stamp kind="found" />
        </div>
      </Section>

      <Section title="Price ticket · due-date card · perforation">
        <div className={styles.ticket}>
          <div className={styles.best} style={{ marginTop: 16 }}>
            <div>
              <div className={styles.big}>$4.99</div>
              <div className={styles.row} style={{ gap: 10, marginTop: 10 }}>
                <Stamp kind="discount">72% off</Stamp>
                <s className="tnum" style={{ font: "500 13px/1 var(--ui)", color: "var(--faint)" }}>
                  $17.99
                </s>
              </div>
            </div>
            <DueDateCard heading="Best at" lines={[{ text: "Libro.fm" }, { text: "ends 13 Dec", hot: true }]} />
          </div>
          <Perforation notchColor="var(--paper)" />
        </div>
      </Section>

      <Section title="Run pill · flap colour = state">
        <div className={styles.stack}>
          <RunPill status={{ kind: "ready" }} onClick={() => {}} />
          <RunPill status={{ kind: "checking", done: 3, total: 6 }} />
          <RunPill status={{ kind: "next", in: "3h 12m" }} />
          <RunPill status={{ kind: "paused", label: "Closed for the month" }} />
        </div>
      </Section>

      <Section title="Switch · segmented · stepper · progress">
        <div className={styles.stack} style={{ alignItems: "stretch" }}>
          <div className={styles.row}>
            <Switch checked={on} onCheckedChange={setOn} label="Include Kindle Unlimited" />
            <Switch checked={off} onCheckedChange={setOff} label="Muted only" />
          </div>
          <Segmented
            label="Show deals"
            value={mode}
            onValueChange={setMode}
            options={[
              { value: "new", label: "New in last check", count: 4 },
              { value: "all", label: "All active", count: 8 },
            ]}
          />
          <Stepper
            label="Minimum discount"
            value={discount}
            onValueChange={setDiscount}
            min={0}
            max={95}
            step={5}
            format={(v) => `${v}%`}
          />
          <ProgressBar label="Importing" value={0.62} valueText="62%" />
          <ProgressBar label="Waiting" />
        </div>
      </Section>

      <Section title="Search · filters · chips">
        <div className={styles.stack} style={{ alignItems: "stretch" }}>
          <SearchField value={q} onValueChange={setQ} placeholder="Search your deals" />
          <div className={styles.row} style={{ gap: 8 }}>
            <FilterMenu
              label="Format"
              value={format}
              onValueChange={setFormat}
              options={[
                { value: "", label: "Any format" },
                { value: "audiobook", label: "Audiobook" },
                { value: "ebook", label: "Ebook" },
              ]}
            />
            <FilterMenu
              multiple
              label="Retailer"
              heading="Retailers"
              value={retailers}
              onValueChange={setRetailers}
              options={[
                { value: "audible", label: "Audible", count: 3 },
                { value: "kobo", label: "Kobo", count: 2 },
                { value: "libro", label: "Libro.fm", count: 1 },
              ]}
            />
            <Chip>Deal type</Chip>
            <Chip selected count={23}>
              Goodreads · book club
            </Chip>
            <Chip icon={<ArrowUpDown aria-hidden="true" />}>Sort: Biggest discount</Chip>
          </div>
        </div>
      </Section>

      <Section title="Check cards · selecting dog-ears">
        <div className={styles.stack} style={{ alignItems: "stretch" }}>
          <CheckCard
            checked={sources.csv}
            onCheckedChange={(c) => setSources((s) => ({ ...s, csv: c }))}
            icon={<FileUp />}
            title="Import an export file"
            description="CSV from your reading app"
          />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <CheckCard
              layout="tile"
              checked={sources.audible}
              onCheckedChange={(c) => setSources((s) => ({ ...s, audible: c }))}
              title="Audible"
              description="Wishlist"
            />
            <CheckCard
              layout="tile"
              checked={sources.kindle}
              onCheckedChange={(c) => setSources((s) => ({ ...s, kindle: c }))}
              title="Kindle"
              description="Wishlist"
            />
          </div>
        </div>
      </Section>

      <Section title="Covers · palette from a title hash, or the image">
        <div className={styles.covers}>
          {[
            "The Lighthouse Cartographer",
            "A Small Map of Everything",
            "Salt & Static",
            "The Quiet Orchard",
            "Notes from the Last Ferry",
            "Hollow Crown of Winter",
            "Everything We Borrowed",
            "Ninety Days of Rain",
          ].map((t, i) => (
            <Cover key={t} title={t} author="Mara Ellison" palette={i} width={72} />
          ))}
          <Cover title="Broken image falls back" imageUrl="data:image/png;base64,broken" width={72} />
        </div>
      </Section>

      <Section title="Loading">
        <div style={{ width: "100%" }}>
          <Skeleton count={2} />
        </div>
      </Section>

      <Section title="Empty">
        <div style={{ width: "100%" }}>
          <EmptyState
            kicker="Empty"
            title="Your TBR is playing hard to get."
            actions={
              <>
                <Button variant="primary" size="sm" icon={<Plus aria-hidden="true" />}>
                  Add books
                </Button>
                <Button variant="ghost" size="sm">
                  See all active
                </Button>
              </>
            }
          >
            None of your 64 books are on sale today. We’ll peek again in{" "}
            <span className="typ" style={{ color: "var(--text)" }}>
              3h 12m
            </span>
            .
          </EmptyState>
        </div>
      </Section>

      <Section title="Error">
        <ErrorCard
          title="Kobo didn’t answer this time."
          actions={
            <>
              <Button variant="primary" size="sm" icon={<RefreshCw aria-hidden="true" />}>
                Retry Kobo
              </Button>
              <Button size="sm">Details</Button>
            </>
          }
        >
          4 of 5 retailers checked — deals below are still current. We’ll retry Kobo on the next run.
        </ErrorCard>
      </Section>

      <Section title="Toast · sheet">
        <div className={styles.stack}>
          <Toast message="Saved. Next check uses the new rules." action={{ label: "Undo", onAction: () => {} }} />
          <div className={styles.row}>
            <ToastDemo />
            <Sheet
              open={sheet}
              onOpenChange={setSheet}
              title="The Lighthouse Cartographer"
              description="Mara Ellison"
              trigger={<Button variant="line">Open sheet</Button>}
              footer={
                <>
                  <Button variant="primary" size="lg" block iconAfter={<ArrowUpRight aria-hidden="true" />}>
                    View deal on Libro.fm
                  </Button>
                  <Button size="lg" iconOnly aria-label="Mute" icon={<BellOff aria-hidden="true" />} />
                </>
              }
            >
              <div className={styles.best}>
                <div className={styles.big}>$4.99</div>
                <DueDateCard heading="Best at" lines={[{ text: "Libro.fm" }, { text: "ends 13 Dec", hot: true }]} />
              </div>
              <Perforation />
              <p style={{ marginTop: 16, color: "var(--muted)" }}>Bottom sheet on phone, centred dialog on desktop.</p>
            </Sheet>
          </div>
        </div>
      </Section>

      <Section title="Colour">
        <div className={styles.swatches}>
          {SWATCHES.map(([name, v]) => (
            <div key={v} className={styles.swatch}>
              <i style={{ background: `var(${v})` }} />
              <b>{name}</b>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type">
        <div className={styles.type}>
          <span style={{ font: "800 36px/1 var(--disp)", letterSpacing: "-0.045em" }}>Deals.</span>
          <span style={{ font: "700 17px/1.2 var(--disp)", letterSpacing: "-0.02em" }}>The Quiet Orchard</span>
          <span style={{ font: "500 13px/1.3 var(--ui)", color: "var(--muted)" }}>Hana Sato · on Kobo</span>
          <span style={{ font: "800 23px/1 var(--ui)" }} className="tnum">
            $4.99 · $17.99
          </span>
          <span className="typ" style={{ fontSize: 13 }}>
            CHECKED 9:02 AM
          </span>
        </div>
      </Section>
    </div>
  );
}

function CollectionDemo() {
  const books = useMemo(() => makeFakeBooks(1240), []);
  const fetchPage = useMemo(() => fakeFetch<FakeBook>(books), [books]);
  const [total, setTotal] = useState<number | null>(null);
  const render = (b: FakeBook, mode: RenderMode) => {
    const n = Number(b.id.slice(1));
    return (
      <BookCard
        mode={mode}
        bookKey={b.id}
        title={b.title}
        authors={b.author}
        format={n % 3 === 0 ? "ebook" : "audiobook"}
        fold={n % 7 === 0 ? "new" : "none"}
        price={n % 4 === 0 ? { amount: "$4.99", list: "$17.99", discount: "72% off" } : undefined}
      />
    );
  };
  return (
    <div className={`${styles.column} ${styles.wide}`}>
      <h2 className={styles.columnTitle}>
        BookCollection · {total === null ? "…" : `${total.toLocaleString("en")} books`}
      </h2>
      <p style={{ color: "var(--muted)", marginBottom: 18 }}>
        Phone: infinite virtualized scroll. Desktop: pages, size and layout in the URL.
      </p>
      <BookCollection<FakeBook>
        label="Demo books"
        fetchPage={fetchPage}
        getKey={(b) => b.id}
        renderItem={render}
        onTotal={setTotal}
      />
    </div>
  );
}

/** Dev-only component gallery (/#/gallery): every component in light and dark, plus the collection demo. */
export default function Gallery() {
  const [pref, setPref] = useThemePref();
  return (
    <ToastProvider>
      <div className={styles.page}>
        <header className={styles.head}>
          <div>
            <Wordmark />
            <p className={styles.kicker}>Design system · B · Folded</p>
            <h1 className={styles.h1}>Component gallery</h1>
          </div>
          <Segmented<ThemePref>
            label="App theme"
            className={styles.themePick}
            value={pref}
            onValueChange={setPref}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </header>
        <div className={styles.columns}>
          <Showcase theme="light" />
          <Showcase theme="dark" />
        </div>
        <CollectionDemo />
      </div>
    </ToastProvider>
  );
}

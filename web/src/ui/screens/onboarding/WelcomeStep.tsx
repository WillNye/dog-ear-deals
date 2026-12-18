import {
  ArrowUpRight, Ban, ChevronDown, Download, Equal, Info, KeyRound, Layers, Lock, Plus, ShieldCheck, Smartphone, Target,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { REGION_CURRENCY, REGION_LABEL, defaultCriteria } from "../../../core";
import type { CurrencyCode, RegionCode } from "../../../engine/api";
import {
  Badge, BookCard, Button, Card, Cover, FormatChip, LinkButton, Stamp, Wordmark, cx, formatMoney, listJoin,
  useIsDesktop, useToast, type BookFormat,
} from "../../components";
import { STORE_LABEL, STORE_ORDER, setupRegion, storeAvailable, type StoreId } from "./flow";
import { REGION_OPTIONS, browserRegion, currencySymbol } from "./format";
import { Hl } from "./Frame";
import { useDevice, useEngineQuery, useSetup } from "./hooks";
import { BOOKS, REPO_URL, SHELF, examplePrice, percentOff, storeReach, type LandingBook } from "./landingBooks";
import { Cta, StoreTile } from "./parts";
import styles from "./Welcome.module.css";

/**
 * Step 1, the landing page: why use this, then "Let's go" into setup. The region is chosen on the Stores step; here
 * the saved region (or the browser's guess) only picks the currency the example prices are written in.
 */
export function WelcomeStep() {
  const { save } = useSetup();
  const navigate = useNavigate();
  const toast = useToast();
  const desktop = useIsDesktop();
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const detected = useMemo(() => browserRegion(), []);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // Coming Back from the next step replaces the button that was pressed: put focus on the heading, like Frame does.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  const s = settings.data;
  const region: RegionCode = s ? setupRegion(s, detected.region) : detected.region;

  const go = async () => {
    if (!s || busy) return;
    setBusy(true);
    try {
      await save({ step: "sources" });
      navigate("/setup/sources");
    } catch {
      toast.show({ message: "That didn’t save. Try again.", tone: "warn" });
      setBusy(false);
    }
  };
  const cta = (
    <Cta arrow onClick={() => void go()} disabled={!s || busy} busy={busy} className={styles.cta}>
      Let’s go
    </Cta>
  );
  const device = useDevice();

  return (
    <div className={styles.landing}>
      <header className={styles.top}>
        <Wordmark size={desktop ? 22 : 18} />
        {desktop && (
          <Button variant="primary" size="sm" onClick={() => void go()} disabled={!s || busy}>
            Let’s go
          </Button>
        )}
      </header>

      <section className={styles.hero} aria-labelledby="landing-title">
        <div className={styles.heroText}>
          <h1 id="landing-title" ref={heading} tabIndex={-1} className={styles.h1}>
            Deals on your <Hl>TBR</Hl>.<br />
            Nothing else.
          </h1>
          <p className={styles.lede}>
            Tell us what you want to read. We’ll check Audible, Kindle, Libro.fm, Chirp and Kobo for those books, and
            show you only the ones on sale.
          </p>
          <div className={styles.ctaRow}>
            {cta}
            <Reassurance device={device} />
          </div>
        </div>
        <Hero region={region} />
      </section>

      <Pitch />
      <HowItWorks />
      <WhatsADeal region={region} />
      <Stores />
      <Whispersync region={region} />
      <Memberships />
      <Regions />
      <Privacy device={device} />
      <OpenSource />
      <Faq device={device} />

      <section className={styles.section} aria-labelledby="landing-final">
        <Card size="panel" flap="new" className={styles.final}>
          <h2 id="landing-final">
            Ready to see what’s <Hl>on sale</Hl>?
          </h2>
          <p>Bring your list, pick your stores, and find out which of your books cost less today.</p>
          <div className={styles.finalCta}>
            {cta}
            <Reassurance device={device} />
          </div>
        </Card>
      </section>

      <footer className={styles.footer}>
        <Wordmark size={16} />
        <p>
          An independent, open-source project. Not affiliated with Amazon, Audible, Kindle, Libro.fm, Chirp or Kobo.
        </p>
      </footer>
    </div>
  );
}

function Reassurance({ device }: { device: string }) {
  return (
    <p className={styles.promise}>
      <Lock aria-hidden="true" />
      Free. No account. Everything stays on this {device}.
    </p>
  );
}

/** "EXAMPLE": every price on this page is made up, and says so. */
function ExampleTag({ className }: { className?: string }) {
  return <span className={cx(styles.example, className)}>Example</span>;
}

function SectionHead({ id, kicker, title, children }: { id: string; kicker: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.head}>
      <p className={styles.kick}>{kicker}</p>
      <h2 id={id}>{title}</h2>
      {children && <p className={styles.sub}>{children}</p>}
    </div>
  );
}

function money(usdCents: number, currency: CurrencyCode, region: RegionCode) {
  const m = examplePrice(usdCents, currency);
  return { money: m, text: formatMoney(m, region) };
}

// ---- hero -------------------------------------------------------------------------------------------------------------
/** A dog-eared catalog page holding three real covers and an example price sticker. Decorative. */
function Hero({ region }: { region: RegionCode }) {
  const currency = REGION_CURRENCY[region];
  const price = money(499, currency, region);
  const list = money(1799, currency, region);
  return (
    <div className={styles.art} aria-hidden="true">
      <div className={styles.pageWrap}>
        <div className={styles.page} />
      </div>
      <span className={styles.pill}>
        <span className={styles.dot} />
        Watching your list
      </span>
      <HeroCover book={BOOKS.hailMary} className={styles.c1} />
      <HeroCover book={BOOKS.fourthWing} className={styles.c2} />
      <HeroCover book={BOOKS.acotar} className={styles.c3} />
      <div className={styles.sticker}>
        <ExampleTag className={styles.stickerTag} />
        <span className="tnum">{price.text}</span>
        <Stamp kind="discount">{percentOff(price.money, list.money)}% off</Stamp>
        <s className="tnum">{list.text}</s>
      </div>
    </div>
  );
}

function HeroCover({ book, className }: { book: LandingBook; className: string }) {
  return <Cover title={book.title} author={book.author} imageUrl={book.cover} width="var(--hero-cover)" className={cx(styles.c, className)} />;
}

// ---- the pitch ----------------------------------------------------------------------------------------------------------
function Pitch() {
  return (
    <section className={styles.section} aria-labelledby="landing-pitch">
      <SectionHead id="landing-pitch" kicker="Why Dog-Ear Deals" title={<>Your list, <Hl>not a feed</Hl>.</>}>
        Deal sites and newsletters show you hundreds of books you never asked about. We start from your to-read list,
        classics and new favourites alike, and tell you when one of those books costs less.
      </SectionHead>
      <ul className={styles.shelf} aria-label="An example to-read list">
        {SHELF.map((b) => (
          <li key={b.title}>
            <Cover title={b.title} author={b.author} imageUrl={b.cover} width="100%" />
            <span className="visually-hidden">
              {b.title} by {b.author}
            </span>
          </li>
        ))}
      </ul>
      <ul className={styles.points}>
        <Point icon={<Target />} title="Only books you want">
          No bestseller lists and no daily-deal filler. If it isn’t on your list, you won’t see it.
        </Point>
        <Point icon={<Layers />} title="Every store at once">
          One list, checked at every store you buy from, so you can see where each book is cheapest today.
        </Point>
        <Point icon={<Ban />} title="Nothing you already own">
          Bought the audiobook already? We read your store libraries and leave out books you own in that format.
        </Point>
      </ul>
    </section>
  );
}

function Point({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className={styles.point}>
      <span className={styles.pointIcon} aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
    </li>
  );
}

// ---- how it works -----------------------------------------------------------------------------------------------------
function HowItWorks() {
  return (
    <section className={styles.section} aria-labelledby="landing-how">
      <SectionHead id="landing-how" kicker="How it works" title={<>Three steps, then <Hl>deals</Hl>.</>} />
      <ol className={styles.steps}>
        <li>
          <span className={styles.num} aria-hidden="true">1</span>
          <h3>Bring your list</h3>
          <p>
            Import your to-read shelf from <b>StoryGraph</b>, <b>Goodreads</b> or <b>Hardcover</b>, or any spreadsheet
            saved as a CSV with titles and authors. Wishlists at the stores you connect come along too.
          </p>
        </li>
        <li>
          <span className={styles.num} aria-hidden="true">2</span>
          <h3>Connect your stores</h3>
          <p>
            Sign in to the stores you buy from. That’s how we see your store’s prices and the books you already own.
            Chirp works without a sign-in.
          </p>
        </li>
        <li>
          <span className={styles.num} aria-hidden="true">3</span>
          <h3>Run a check</h3>
          <p>
            We look up every book on your list at every store you picked, then show the ones that meet your rules.
            Check again whenever you like, up to once every 8 hours.
          </p>
        </li>
      </ol>
    </section>
  );
}

// ---- what makes a deal ------------------------------------------------------------------------------------------------
interface ExampleDeal {
  book: LandingBook;
  format: BookFormat;
  store: string;
  price: number;
  list: number;
  lowest?: boolean;
}
const EXAMPLE_DEALS: readonly ExampleDeal[] = [
  { book: BOOKS.hailMary, format: "audiobook", store: "Audible", price: 599, list: 2999, lowest: true },
  { book: BOOKS.loveHypothesis, format: "ebook", store: "Kindle", price: 199, list: 1199 },
  { book: BOOKS.pride, format: "ebook", store: "Kobo", price: 99, list: 399 },
];

function WhatsADeal({ region }: { region: RegionCode }) {
  const currency = REGION_CURRENCY[region];
  const rules = defaultCriteria(region);
  const cap = formatMoney(rules.maxPrice, region, { whole: true });
  return (
    <section className={styles.section} aria-labelledby="landing-deal">
      <SectionHead id="landing-deal" kicker="What counts as a deal" title={<>Your rules, <Hl>your deals</Hl>.</>}>
        A deal is a book on your list that’s at least <b>{rules.minDiscountPct}% off</b> and costs under <b>{cap}</b>.
        Those are just the starting rules: change either one whenever you like. Every check also records the price, so
        you build a price history for each book and can tell a real low from a routine sale.
      </SectionHead>
      <div className={styles.deals}>
        {EXAMPLE_DEALS.map((d) => {
          const price = examplePrice(d.price, currency);
          const list = examplePrice(d.list, currency);
          return (
            <BookCard
              key={d.book.title}
              title={d.book.title}
              authors={d.book.author}
              format={d.format}
              coverUrl={d.book.cover}
              fold="active"
              badges={
                <>
                  <ExampleTag />
                  {d.lowest && <Badge kind="lowest" />}
                </>
              }
              price={{
                amount: formatMoney(price, region),
                list: formatMoney(list, region),
                discount: `${percentOff(price, list)}% off`,
              }}
              footer={
                <span>
                  on <b>{d.store}</b>
                </span>
              }
            />
          );
        })}
      </div>
      <p className={styles.caption}>
        <Info aria-hidden="true" />
        Examples with made-up prices, to show what a deal looks like. Real deals come from your own checks.
      </p>
    </section>
  );
}

// ---- stores and formats -----------------------------------------------------------------------------------------------
const STORE_FORMATS: Readonly<Record<StoreId, readonly BookFormat[]>> = {
  audible: ["audiobook"], kindle: ["ebook"], librofm: ["audiobook"], chirp: ["audiobook"], kobo: ["ebook", "audiobook"],
};
function Stores() {
  return (
    <section className={styles.section} aria-labelledby="landing-stores">
      <SectionHead id="landing-stores" kicker="Stores and formats" title={<>Five stores. <Hl>Ebooks and audiobooks</Hl>.</>}>
        Turn on the stores you actually buy from. Each book is checked in every format you track, so the audiobook and
        the ebook each get their own deals.
      </SectionHead>
      <ul className={styles.stores}>
        {STORE_ORDER.map((s) => (
          <li key={s} className={styles.store}>
            <StoreTile kind={s} large />
            <div>
              <h3>{STORE_LABEL[s]}</h3>
              <div className={styles.formats}>
                {STORE_FORMATS[s].map((f) => (
                  <FormatChip key={f} format={f} />
                ))}
              </div>
              <p>{storeReach(s)}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- Whispersync ------------------------------------------------------------------------------------------------------
function Whispersync({ region }: { region: RegionCode }) {
  const currency = REGION_CURRENCY[region];
  const ebook = examplePrice(199, currency);
  const narration = examplePrice(399, currency);
  const total = { amount: ebook.amount + narration.amount, currency };
  const alone = examplePrice(2499, currency);
  return (
    <section className={styles.section} aria-labelledby="landing-ws">
      <Card size="panel" className={styles.ws}>
        <div className={styles.wsText}>
          <p className={styles.kick}>Whispersync pricing</p>
          <h2 id="landing-ws">
            Own the ebook, get the audiobook for <Hl>less</Hl>.
          </h2>
          <p>
            Amazon sells the Audible narration of many books at a steep discount to people who own the Kindle ebook.
            It’s called Whispersync for Voice, and it means the ebook plus the narration can cost far less than the
            audiobook on its own.
          </p>
          <p>
            Track both Audible and Kindle and we do the maths. When the pair is cheaper, the deal shows the combined
            price and tells you what to buy. Already own the ebook, or it’s in Kindle Unlimited and you’re a member?
            Then you only pay for the narration. Amazon doesn’t offer this in Canada.
          </p>
        </div>
        <figure className={styles.sum}>
          <figcaption className="visually-hidden">
            An example: the Kindle ebook at {formatMoney(ebook, region)} plus the Audible narration at{" "}
            {formatMoney(narration, region)} is {formatMoney(total, region)}, instead of {formatMoney(alone, region)} for
            the audiobook alone.
          </figcaption>
          <div className={styles.sumRow} aria-hidden="true">
            <Cover title={BOOKS.dcc.title} author={BOOKS.dcc.author} imageUrl={BOOKS.dcc.cover} width={72} />
            <div className={styles.sumLines}>
              <ExampleTag />
              <p>
                <span>Kindle ebook</span>
                <b className="tnum">{formatMoney(ebook, region)}</b>
              </p>
              <p>
                <span>
                  <Plus /> Audible narration
                </span>
                <b className="tnum">{formatMoney(narration, region)}</b>
              </p>
              <p className={styles.sumTotal}>
                <span>
                  <Equal /> You pay
                </span>
                <b className="tnum">{formatMoney(total, region)}</b>
              </p>
              <p className={styles.sumAlone}>
                <span>Audiobook alone</span>
                <s className="tnum">{formatMoney(alone, region)}</s>
              </p>
            </div>
          </div>
        </figure>
      </Card>
    </section>
  );
}

// ---- memberships ------------------------------------------------------------------------------------------------------
const MEMBERSHIPS: readonly { name: string; store: StoreId; what: string }[] = [
  { name: "Audible Plus", store: "audible", what: "Audiobooks in the Plus Catalog are left out" },
  { name: "Kindle Unlimited", store: "kindle", what: "Ebooks you can borrow with Kindle Unlimited are left out" },
  { name: "Kobo Plus", store: "kobo", what: "Books in Kobo Plus are left out" },
];

function Memberships() {
  return (
    <section className={styles.section} aria-labelledby="landing-members">
      <SectionHead id="landing-members" kicker="Memberships" title={<>Already a member? <Hl>We’ll know</Hl>.</>}>
        Tell us if you have <b>Audible Plus</b>, <b>Kindle Unlimited</b> or <b>Kobo Plus</b>. Books included in your
        membership won’t show up as deals, because you can already read or listen to them at no extra cost.
      </SectionHead>
      <ul className={styles.members}>
        {MEMBERSHIPS.map((m) => (
          <li key={m.name}>
            <StoreTile kind={m.store} />
            <span>
              <b>{m.name}</b>
              {m.what}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- regions ----------------------------------------------------------------------------------------------------------
/**
 * The region cards: stores that share a currency and the same set of supported stores (the euro stores) share a card,
 * named after the stores' countries ("Europe: France, Germany, Italy and Spain"), so the page doesn't repeat itself.
 */
export function regionGroups(): { codes: RegionCode[]; label: string; currency: CurrencyCode; stores: string[] }[] {
  const groups = new Map<string, { codes: RegionCode[]; currency: CurrencyCode; stores: string[] }>();
  for (const o of REGION_OPTIONS) {
    const currency = REGION_CURRENCY[o.code];
    const stores = STORE_ORDER.filter((s) => storeAvailable(s, o.code)).map((s) => STORE_LABEL[s]);
    const key = `${currency}|${stores.join(",")}`;
    const g = groups.get(key);
    if (g) g.codes.push(o.code);
    else groups.set(key, { codes: [o.code], currency, stores });
  }
  const label = (codes: RegionCode[]) => {
    if (codes.length === 1) return REGION_OPTIONS.find((o) => o.code === codes[0])?.label ?? REGION_LABEL[codes[0]];
    return `Europe: ${listJoin(codes.map((c) => REGION_LABEL[c]))}`;
  };
  return [...groups.values()].map((g) => ({ ...g, label: label(g.codes) }));
}

function Regions() {
  return (
    <section className={styles.section} aria-labelledby="landing-regions">
      <SectionHead id="landing-regions" kicker="Regions" title={<>Shop in <Hl>your</Hl> store.</>}>
        Prices come from the store you buy from, in its currency. Pick that store, not where you live: you choose it
        during setup and can change it in Settings.
      </SectionHead>
      <ul className={styles.regions}>
        {regionGroups().map((g) => (
          <li key={g.codes.join("-")}>
            <b>{g.label}</b>
            <span className={styles.cur}>
              {currencySymbol(g.currency, g.codes[0])} {g.currency}
            </span>
            <p>{listJoin(g.stores)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- privacy ----------------------------------------------------------------------------------------------------------
function Privacy({ device }: { device: string }) {
  return (
    <section className={styles.section} aria-labelledby="landing-privacy">
      <SectionHead id="landing-privacy" kicker="Privacy" title={<>Your books stay <Hl>with you</Hl>.</>} />
      <ul className={styles.points}>
        <Point icon={<Smartphone />} title="On your device">
          Your lists, prices and history live in this browser on this {device}. There’s no account to make and no
          server keeping a copy.
        </Point>
        <Point icon={<KeyRound />} title="Sign-ins we never keep">
          Stores don’t let websites talk to them directly, so requests pass through our small relay. Your password
          passes through it once, when you sign in, and is never stored or logged there.
        </Point>
        <Point icon={<ShieldCheck />} title="Read only">
          We read prices, your library and your wishlist. We never buy anything or change your store accounts.
        </Point>
        <Point icon={<Download />} title="Yours to take">
          Export a backup file from Settings to keep a copy or move to another device, or delete everything at once.
        </Point>
      </ul>
    </section>
  );
}

// ---- open source ------------------------------------------------------------------------------------------------------
function OpenSource() {
  return (
    <section className={styles.section} aria-labelledby="landing-oss">
      <Card size="panel" className={styles.oss}>
        <div>
          <p className={styles.kick}>Free and open source</p>
          <h2 id="landing-oss">
            No ads. No subscription. <Hl>Nothing hidden</Hl>.
          </h2>
          <p>Dog-Ear Deals is free to use, and all of its code is public, so anyone can check what it does with your data.</p>
        </div>
        <LinkButton href={REPO_URL} variant="line" iconAfter={<ArrowUpRight aria-hidden="true" />}>
          View the code on GitHub
        </LinkButton>
      </Card>
    </section>
  );
}

// ---- FAQ --------------------------------------------------------------------------------------------------------------
function Faq({ device }: { device: string }) {
  const items: { q: string; a: ReactNode }[] = [
    {
      q: "Does it cost anything?",
      a: "No. Dog-Ear Deals is free, with no account, no subscription and no ads.",
    },
    {
      q: "Why do I sign in to my stores?",
      a: "Audible, Kindle, Libro.fm and Kobo only share prices and your library with a signed-in customer. Your library is how we leave out books you already own. Chirp’s prices need no sign-in.",
    },
    {
      q: "Can it buy anything or change my account?",
      a: "No. It only reads prices, your library and your wishlist. Buying is always up to you, in the store’s own app or site.",
    },
    {
      q: "How often does it check prices?",
      a: "Whenever you press Check for deals, up to once every 8 hours, so the stores aren’t flooded with requests. Keep the app open until the check finishes; you can watch its progress store by store.",
    },
    {
      q: "Does it work on my phone?",
      a: "Yes. It runs in Safari or Chrome on iPhone and Android, and on desktop browsers. You can add it to your Home Screen to open it like an app.",
    },
    {
      q: "What happens if I clear my browser data?",
      a: `Your lists and price history live only in this browser, so clearing it deletes them. Export a backup from Settings first, or to move to another ${device === "phone" ? "phone or computer" : "device"}.`,
    },
    {
      q: "Where does my to-read list come from?",
      a: "From an export file you download from StoryGraph, Goodreads or Hardcover, or your own spreadsheet with Title and Authors columns, plus the wishlists at stores you connect. You can add more than one list.",
    },
    {
      q: "I used TBR Deal Finder on my computer. Is this the same thing?",
      a: "It’s the same idea, rebuilt to run in a browser on your phone or computer. Your StoryGraph, Goodreads and Hardcover exports work the same way; price history starts fresh with your first check here.",
    },
  ];
  return (
    <section className={styles.section} aria-labelledby="landing-faq">
      <SectionHead id="landing-faq" kicker="FAQ" title="Questions, answered." />
      <div className={styles.faq}>
        {items.map((i) => (
          <details key={i.q} className={styles.qa}>
            <summary>
              {i.q}
              <ChevronDown aria-hidden="true" />
            </summary>
            <p>{i.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

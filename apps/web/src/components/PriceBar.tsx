import { naira, pct } from '../lib/format';

/**
 * The price build-up, the app's signature. The bar is scaled to whichever is
 * larger, the price or the full cost (direct + overhead), and a tick marks the
 * price. Overhead is a share of the price (spec 2.4.7, 2.6.4). When cost runs
 * past the price, the overrun beyond the tick is hatched as loss, so a loss reads
 * as cost overrunning the price, not as a slice of it. Widths are display only;
 * every figure shown comes from the API's decimal strings.
 */
type Marker = { at: string; label: string };

function geometry(price: string, direct: string, overhead: string, markers: Marker[]) {
  const p = Number(price);
  const d = Number(direct);
  const o = Number(overhead);
  const cost = d + o;
  const scale = Math.max(p, cost, ...markers.map((m) => Number(m.at))) || 1;
  const w = (v: number) => `${Math.max(0, (v / scale) * 100)}%`;
  /** Tick labels near the right edge sit to the left of the tick, inside the card. */
  const side = (v: number) => (v / scale > 0.7 ? 'pricebar-tick end' : 'pricebar-tick');
  return { p, d, o, cost, w, side, loss: cost > p };
}

export function PriceBar({
  price,
  direct,
  overhead,
  profit,
  margin,
  label = 'Selling price',
  hideTotal,
  statement,
}: {
  price: string | null;
  direct: string | null;
  overhead: string | null;
  profit: string | null;
  margin?: string | null;
  label?: string;
  /** Leave out the large price line when the page band already shows it. */
  hideTotal?: boolean;
  /** Set the build-up as a ruled statement beneath the bar: price, less each cost, profit. */
  statement?: {
    unit: string;
    /** Column heading for the price the bar is drawn at. */
    heading: string;
    overheadRate?: string | null;
    /** Each line as a share of the price, already formatted. */
    share?: { direct: string; overhead: string; margin: string };
    /** A second price to read against the first, such as the price charged today. */
    compare?: { heading: string; price: string; overhead: string; profit: string } | null;
  };
}) {
  if (!price || !direct || !overhead || profit === null) return null;
  const g = geometry(price, direct, overhead, []);
  const lossAmount = profit.startsWith('-') ? profit.slice(1) : null;

  const bar = (
    <>
      <div
        className="pricebar-track"
        role="img"
        aria-label={`At ${naira(price)}: direct cost ${naira(direct)}, overhead ${naira(overhead)}, ${lossAmount ? `loss ${naira(lossAmount)}` : `profit ${naira(profit)}`}`}
      >
        <i className="pricebar-seg direct" style={{ left: 0, width: g.w(g.d) }}>{g.d / Math.max(g.p, g.cost) > 0.14 && naira(direct, 0)}</i>
        <i className="pricebar-seg overhead" style={{ left: g.w(g.d), width: g.w(g.o) }}>{!g.loss && g.o / Math.max(g.p, g.cost) > 0.12 && naira(overhead, 0)}</i>
        {!g.loss && (
          <i className="pricebar-seg profit" style={{ left: g.w(g.cost), width: g.w(g.p - g.cost) }}>{(g.p - g.cost) / g.p > 0.12 && naira(profit, 0)}</i>
        )}
        {g.loss && <i className="pricebar-seg loss" style={{ left: g.w(g.p), width: g.w(g.cost - g.p) }} title="Cost above the price" />}
        <span className={g.side(g.p)} style={{ left: g.w(g.p) }}><span>Price {naira(price, 0)}</span></span>
      </div>
      <figcaption className="pricebar-legend">
        <span><i style={{ background: 'var(--slate)' }} />Direct cost {naira(direct)}</span>
        <span><i style={{ background: 'var(--gold)' }} />Overhead {naira(overhead)}</span>
        {lossAmount ? (
          <span className="loss-text"><i style={{ background: 'var(--loss)' }} />Loss {naira(lossAmount)} per unit</span>
        ) : (
          <span><i style={{ background: 'var(--profit)' }} />Profit {naira(profit)}</span>
        )}
      </figcaption>
    </>
  );

  return (
    <figure className="pricebar">
      {!hideTotal && (
        <div className="pricebar-total">
          <strong>{naira(price)}</strong>
          <span className="muted">{label}{margin != null && `, ${pct(margin)} margin`}</span>
        </div>
      )}
      {bar}
      {statement && <Statement s={statement} price={price} direct={direct} overhead={overhead} profit={profit} />}
    </figure>
  );
}

const signed = (v: string) => (v.startsWith('-') ? `(${naira(v.slice(1))})` : naira(v));

function Statement({ s, price, direct, overhead, profit }: { s: NonNullable<Parameters<typeof PriceBar>[0]['statement']>; price: string; direct: string; overhead: string; profit: string }) {
  const c = s.compare;
  const loss = profit.startsWith('-');
  const cLoss = c?.profit.startsWith('-');
  const result = c && loss !== cLoss ? 'Profit or loss' : loss ? 'Loss' : 'Profit';
  return (
    <table className={c ? 'statement compare' : 'statement'}>
      <thead>
        <tr>
          <td />
          <th scope="col">{s.heading}</th>
          {s.share && <th scope="col" className="share">Share of price</th>}
          {c && <th scope="col">{c.heading}</th>}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Price per {s.unit}</th>
          <td>{naira(price)}</td>
          {s.share && <td className="share">100%</td>}
          {c && <td>{naira(c.price)}</td>}
        </tr>
        <tr className="less">
          <th scope="row">Less direct cost</th>
          <td>({naira(direct)})</td>
          {s.share && <td className="share">{s.share.direct}</td>}
          {c && <td>({naira(direct)})</td>}
        </tr>
        <tr className="less">
          <th scope="row">Less overhead{s.overheadRate ? `, ${s.overheadRate} of the price` : ''}</th>
          <td>({naira(overhead)})</td>
          {s.share && <td className="share">{s.share.overhead}</td>}
          {c && <td>({naira(c.overhead)})</td>}
        </tr>
        <tr className="total">
          <th scope="row">{result} per {s.unit}</th>
          <td className={loss ? 'loss' : undefined}>{signed(profit)}</td>
          {s.share && <td className="share">{s.share.margin}</td>}
          {c && <td className={cLoss ? 'loss' : undefined}>{signed(c.profit)}</td>}
        </tr>
      </tbody>
    </table>
  );
}

/** Compact build-up for list rows: same scale and price tick, no labels. */
export function MiniBar({
  price,
  direct,
  overhead,
  profit,
  wide,
}: {
  price: string | null;
  direct: string | null;
  overhead: string | null;
  profit: string | null;
  wide?: boolean;
}) {
  if (!price || !direct || !overhead || profit === null) return <span className="muted">—</span>;
  const g = geometry(price, direct, overhead, []);
  return (
    <span className={wide ? 'mini-bar wide' : 'mini-bar'} aria-hidden="true">
      <i style={{ left: 0, width: g.w(g.d), background: 'var(--slate)' }} />
      <i style={{ left: g.w(g.d), width: g.w(g.o), background: 'var(--gold)' }} />
      {g.loss ? (
        <i className="hatch" style={{ left: g.w(g.p), width: g.w(g.cost - g.p) }} />
      ) : (
        <i style={{ left: g.w(g.cost), width: g.w(g.p - g.cost), background: 'var(--profit)' }} />
      )}
      <b style={{ left: g.w(g.p) }} />
    </span>
  );
}

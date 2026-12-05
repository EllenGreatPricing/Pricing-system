import { Link } from 'react-router';

/**
 * The Ellen Great "EG" monogram, from ellengreat.com/brand/mark.svg
 * (fill #0C4129, gold #C9A84C edge). Inlined so it renders without a request.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="-1.9 -1.9 389.8 549.8" aria-hidden="true" focusable="false">
      <g style={{ fill: 'var(--mark-fill, #0C4129)' }} stroke="#C9A84C" strokeWidth="14" strokeLinejoin="miter">
        <polygon points="0,0 386,0 386,81 0,81" />
        <polygon points="0,142 386,142 386,226 84,226 84,309 207,309 207,392 0,392" />
        <polygon points="258,309 386,309 386,546 0,546 0,462 298,462 298,391 258,391" />
      </g>
      <rect x="251.4" y="226" width="4.4" height="195" rx="2.2" fill="#C9A84C" />
    </svg>
  );
}

export function BrandLink({ to, product }: { to: string; product?: string }) {
  return (
    <Link to={to} className="brand" aria-label="Ellen Great Consulting, home">
      <BrandMark />
      <span className="brand-text">
        <span className="brand-name">Ellen Great</span>
        {product && <span className="brand-product">{product}</span>}
      </span>
    </Link>
  );
}

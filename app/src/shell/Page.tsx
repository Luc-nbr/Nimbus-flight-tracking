import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { CloseIcon } from "../components/icons";
import { placeOf, usePlaces } from "./places";

/**
 * A screen over the whole window. With `beside` it leaves the right part to the
 * map, for what is about a place or a route: styles.css has its width, and the
 * map keeps its routes in what is left (map/layers fitPadding). Fly and Cabin
 * are the only ones in a small window over the map (Panel). `narrow`: the map
 * is what you came for, the page only tells about it.
 */
export function Page({
  title,
  place = false,
  subtitle,
  actions,
  onClose,
  hero,
  beside = false,
  narrow = false,
  titleClassName = "",
  children,
}: {
  title: ReactNode;
  /** The heading names the other screens of this place as well. */
  place?: boolean;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** Where the cross goes; without it to the map. */
  onClose?: () => void;
  /** A banner behind the heading. */
  hero?: ReactNode;
  beside?: boolean;
  narrow?: boolean;
  titleClassName?: string;
  children?: ReactNode;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // A change of screen moves the page itself (styles.css): then it does not fade in as well.
  const [enter] = useState(() => (document.documentElement.dataset.change ? "" : "page-enter"));
  const { places } = usePlaces();
  const screens = place ? (placeOf(pathname, places)?.screens ?? []) : [];
  return (
    <section className={`page scroll-thin overflow-y-auto ${beside ? "is-beside" : ""} ${narrow ? "is-narrow" : ""} ${hero ? "has-hero" : ""} ${enter}`}>
      {hero && <div className="page-hero">{hero}</div>}
      <header className="page-head">
        <div className="min-w-0 flex-1">
          {screens.length > 1 ? (
            <nav className="panel-places" aria-label="Screens here">
              {screens.map((s) =>
                s.to === pathname ? (
                  <h2 key={s.to} aria-current="page">
                    {s.label}
                  </h2>
                ) : (
                  <Link key={s.to} to={s.to}>
                    {s.label}
                  </Link>
                ),
              )}
            </nav>
          ) : (
            <h2 className={`panel-title truncate ${titleClassName}`}>{title}</h2>
          )}
          {subtitle && <div className="page-sub">{subtitle}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        <button onClick={onClose ?? (() => navigate("/"))} className="press page-close" aria-label="Close" title={onClose ? "Close" : "To the map"}>
          <CloseIcon width={15} height={15} />
        </button>
      </header>
      <div className="page-body">{children}</div>
    </section>
  );
}

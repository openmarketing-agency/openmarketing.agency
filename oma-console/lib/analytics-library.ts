/** Selects the OpenUI dashboard components used by generated workspace reports. */

import { library } from "@openuidev/dashboard-library";
import { createLibrary } from "@openuidev/react-lang";
import { createContext, createElement, useContext, type ComponentType } from "react";

const components = library.components;

/** One sentence per KPI label or card title, saying what it shows. The console reads it from the plan. */
export const AnalyticsTooltips = createContext<Record<string, string>>({});

/**
 * The same component with a ⓘ in its corner that explains it on hover or focus. It keeps the library's schema
 * and ref, so the dashboard language and every slot that holds it are unchanged.
 */
function explained<T extends typeof components.Kpi | typeof components.Card>(base: T, nameOf: (props: Record<string, unknown>) => unknown): T {
  const View = base.component as unknown as ComponentType<{ props: Record<string, unknown> }>;
  function Explained(input: { props: Record<string, unknown> }) {
    const tips = useContext(AnalyticsTooltips);
    const name = nameOf(input.props);
    const tip = typeof name === "string" ? tips[name.trim()] : undefined;
    const inner = createElement(View, input);
    if (!tip) return inner;
    return createElement("div", { className: "analytics-info" }, inner,
      createElement("span", { className: "analytics-info-icon", tabIndex: 0, role: "img", "aria-label": tip, "data-tip": tip }, "i"));
  }
  return { ...base, component: Explained } as T;
}

export const analyticsLibrary = createLibrary({
  root: "Dashboard",
  components: [
    components.Dashboard, components.FilterBar, components.SelectFilter,
    components.Section, components.Row, explained(components.Card, (props) => props.title),
    components.Kpis, explained(components.Kpi, (props) => props.label), components.Stat,
    components.Bars, components.TimeSeries, components.Series,
    components.Table, components.Column,
  ],
});

/**
 * The Plotly drawer: the only place that calls Plotly. A drawer draws a figure
 * live into a fixed-height box, as a still picture, and frees what it drew.
 */
import Plotly from "plotly.js-dist-min";
import type { PlotlyFigure } from "./kind";

export interface ChartDrawer<Figure> {
  /** The empty box a live chart is drawn into; it must be in the page before `live`. */
  box(figure: Figure, label: string): HTMLElement;
  live(box: HTMLElement, figure: Figure): Promise<void>;
  /** A still picture of the whole figure, or undefined when it cannot be made. */
  still(figure: Figure, label: string): Promise<HTMLImageElement | undefined>;
  release(box: HTMLElement): void;
}

// The width follows the panel, the height is the figure's own.
function heightOf(figure: PlotlyFigure): number {
  return typeof figure.layout.height === "number" ? figure.layout.height : 450;
}

export const plotlyDrawer: ChartDrawer<PlotlyFigure> = {
  box(figure, label) {
    const chart = document.createElement("div");
    chart.className = "bv-out-plotly";
    chart.style.height = `${heightOf(figure)}px`;
    chart.setAttribute("role", "img");
    chart.setAttribute("aria-label", label);
    return chart;
  },
  async live(box, figure) {
    await Plotly.newPlot(
      box,
      figure.data,
      { ...figure.layout, height: heightOf(figure) },
      {
        responsive: true,
        displayModeBar: false,
      },
    );
  },
  async still(figure, label) {
    // A still picture of the whole figure at its own size; the box scales it down.
    try {
      const { width, height } = figure.layout;
      const src = await Plotly.toImage(
        { data: figure.data, layout: figure.layout },
        {
          format: "svg",
          width: typeof width === "number" ? width : 700,
          height: typeof height === "number" ? height : 450,
        },
      );
      const picture = document.createElement("img");
      picture.className = "bv-out-img bv-out-plotly-still";
      picture.alt = label;
      picture.setAttribute("role", "img");
      picture.setAttribute("aria-label", label);
      picture.src = src;
      return picture;
    } catch {
      return undefined;
    }
  },
  release(box) {
    Plotly.purge(box);
  },
};

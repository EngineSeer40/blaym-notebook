/**
 * @jest-environment jsdom
 */
import type { OutputItem } from "blaym-notebook-types";
import { outputKind } from "../../viewer/outputs/kind";

const item = (...mimeTypes: string[]) =>
  ({ mimeTypes }) as unknown as OutputItem;
const kindOf = (bundle: Record<string, unknown>) =>
  outputKind(item(...Object.keys(bundle)), bundle);

describe("outputKind", () => {
  it("reads a Plotly figure from data, hides loaders, and labels scripted HTML", () => {
    const html =
      '<div id="a" class="plotly-graph-div"></div><script>window.PLOTLYENV={};' +
      'if (document.getElementById("a")) { Plotly.newPlot("a", ' +
      '[{"x":{"dtype":"i2","bdata":"AQID"},"name":"a ] \\" , {","type":"bar"}], ' +
      '{"title":{"text":"T)"}}, {"responsive":true}).then(function(){}) }</script>';
    const chart = kindOf({ "text/html": html });
    expect(chart).toMatchObject({
      kind: "plotly",
      figure: {
        data: [{ x: { dtype: "i2", bdata: "AQID" }, name: 'a ] " , {' }],
        layout: { title: { text: "T)" } },
      },
      fallback: { kind: "nothing" },
    });

    expect(
      kindOf({ "text/html": "<script>window.Plotly = Plotly;</script>" }),
    ).toEqual({ kind: "nothing" });
    expect(
      kindOf({ "text/html": '<script>Plotly.newPlot("a", [bad</script>' }),
    ).toEqual({ kind: "nothing" });
    expect(
      kindOf({ "text/html": "<div>chart</div><script>draw()</script>" }),
    ).toEqual({
      kind: "placeholder",
      mime: "text/html",
      icon: "other",
      word: "interactive output · not shown in history",
    });

    expect(
      kindOf({ "text/html": "<table><tr><td>1</td></tr></table>" }).kind,
    ).toBe("table");
    expect(
      kindOf({
        "application/vnd.plotly.v1+json": { data: [], layout: {} },
      }).kind,
    ).toBe("plotly");
    expect(kindOf({ "image/png": "AAAA" }).kind).toBe("image");
  });
});

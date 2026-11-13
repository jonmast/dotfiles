import assert from "node:assert/strict";
import test from "node:test";

import { formatNode, listedNodes, parseUiXml } from "../lib/ui.mjs";

const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node text="" resource-id="android:id/content" class="android.widget.FrameLayout" clickable="false" bounds="[0,0][1280,800]">
<node text="" resource-id="Screen.PinVerification" class="android.view.ViewGroup" clickable="false" bounds="[0,0][1280,792]">
<node text="Shop location" resource-id="" class="android.widget.TextView" clickable="false" bounds="[540,126][740,150]" />
<node text="" resource-id="Component.PINPad" class="android.view.ViewGroup" clickable="false" bounds="[400,250][880,680]">
<node text="" content-desc="1" resource-id="Component.PINPad.KeyPad.DigitButton.1" class="android.view.ViewGroup" clickable="true" bounds="[500,324][590,412]">
<node text="1" resource-id="" class="android.widget.TextView" clickable="false" bounds="[535,350][555,386]" />
</node>
<node text="" resource-id="Component.PINPad.Field" class="android.widget.EditText" clickable="false" bounds="[500,270][780,300]" />
</node>
<node text="" resource-id="FadeIn" class="android.view.ViewGroup" clickable="false" bounds="[0,700][1280,750]" />
<node text="" resource-id="Hidden" class="android.view.View" clickable="true" bounds="[0,0][0,0]" />
</node>
</node>
</hierarchy>`;

test("ui lists clickable elements, fields and standalone text, not wrappers or repeated labels", () => {
  const lines = listedNodes(parseUiXml(xml)).map(formatNode);

  assert.deepEqual(lines, [
    "640,138 [   ] Shop location",
    "545,368 [c  ] 1 | Component.PINPad.KeyPad.DigitButton.1",
    "640,285 [ e ] Component.PINPad.Field",
  ]);
});

test("a label is kept when it differs from the clickable element around it", () => {
  const nodes = parseUiXml(`<hierarchy>
<node text="" content-desc="Checkout" resource-id="" clickable="true" bounds="[0,0][200,100]">
<node text="$12.00" resource-id="" clickable="false" bounds="[10,10][190,90]" />
</node>
</hierarchy>`);

  assert.deepEqual(listedNodes(nodes).map(formatNode), ["100,50 [c  ] Checkout", "100,50 [   ] $12.00"]);
});

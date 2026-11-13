// Android's uiautomator dump: <hierarchy rotation="0"><node ...><node .../></node></hierarchy>. Only the attribute
// set below is read; nesting is irrelevant to a flat list of what is on screen.

const ATTRIBUTE = /([a-zA-Z0-9:_-]+)="([^"]*)"/g;
const BOUNDS = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/;

const TEXT_FIELD_CLASSES = new Set([
  "android.widget.EditText",
  "android.widget.AutoCompleteTextView",
  "android.widget.MultiAutoCompleteTextView",
  "android.widget.SearchView$SearchAutoComplete",
]);

export function decodeEntities(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#10;", "\n")
    .replaceAll("&#13;", "\r")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

export function parseUiXml(xml) {
  const nodes = [];
  const tag = /<node\b([^>]*)>/g;

  for (const match of xml.matchAll(tag)) {
    const attributes = {};

    for (const attribute of match[1].matchAll(ATTRIBUTE)) attributes[attribute[1]] = decodeEntities(attribute[2]);

    const bounds = BOUNDS.exec(attributes.bounds ?? "");

    if (bounds === null) continue;

    const [left, top, right, bottom] = bounds.slice(1).map(Number);

    nodes.push({
      text: attributes.text ?? "",
      contentDesc: attributes["content-desc"] ?? "",
      resourceId: attributes["resource-id"] ?? "",
      className: attributes.class ?? "",
      packageName: attributes.package ?? "",
      clickable: attributes.clickable === "true",
      longClickable: attributes["long-clickable"] === "true",
      checkable: attributes.checkable === "true",
      checked: attributes.checked === "true",
      enabled: attributes.enabled !== "false",
      focused: attributes.focused === "true",
      scrollable: attributes.scrollable === "true",
      password: attributes.password === "true",
      bounds: { left, top, right, bottom },
    });
  }

  if (nodes.length === 0) throw new Error("The UI dump had no nodes");

  return nodes;
}

export function isVisible(node) {
  return node.bounds.right > node.bounds.left && node.bounds.bottom > node.bounds.top;
}

export function center(bounds) {
  return {
    x: Math.round((bounds.left + bounds.right) / 2),
    y: Math.round((bounds.top + bounds.bottom) / 2),
  };
}

export function collapseWhitespace(value) {
  return value.replaceAll("\u00a0", " ").replaceAll(/\s+/g, " ").trim();
}

export function nodeLabel(node) {
  return collapseWhitespace(node.text) || collapseWhitespace(node.contentDesc) || node.resourceId;
}

export function nodeDetail(node) {
  return [node.text, node.contentDesc, node.resourceId].map(collapseWhitespace).filter(Boolean).join(" | ");
}

export function findNode(nodes, pattern) {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(escapeRegExp(pattern), "i");

  for (const node of nodes) {
    if (!isVisible(node)) continue;
    regex.lastIndex = 0;

    if (regex.test(nodeDetail(node))) return node;
  }

  return undefined;
}

export function isTextField(node) {
  return TEXT_FIELD_CLASSES.has(node.className) || node.className.includes("EditText");
}

export function fieldName(node) {
  const label = collapseWhitespace(node.contentDesc);
  const value = collapseWhitespace(node.text);

  if (label !== "" && label !== value) return label;

  return value;
}

// Fields are named by their accessibility label ("Street address"), which a filled field may carry as
// "<label>, <value>"; fall back to any label that starts with the wanted one, then to text/hint.
export function findField(nodes, label) {
  const wanted = collapseWhitespace(label).toLowerCase();
  const fields = nodes.filter((node) => isTextField(node) && isVisible(node));
  const name = (node) => fieldName(node).toLowerCase();

  const tiers = [
    (value) => value === wanted || value.startsWith(`${wanted},`),
    (value) => value.startsWith(`${wanted} (`),
    (value) => value.startsWith(wanted),
  ];

  for (const matches of tiers) {
    const field = fields.find((node) => matches(name(node)));

    if (field !== undefined) return field;
  }

  return undefined;
}

export function sameField(before, after) {
  if (before === after) return true;
  if (before.resourceId !== "" && before.resourceId === after.resourceId) return true;

  // No resource id: the same field keeps most of its bounds (a filled field doesn't move).
  const overlapX = Math.min(before.bounds.right, after.bounds.right) - Math.max(before.bounds.left, after.bounds.left);
  const overlapY = Math.min(before.bounds.bottom, after.bounds.bottom) - Math.max(before.bounds.top, after.bounds.top);
  const area = (before.bounds.right - before.bounds.left) * (before.bounds.bottom - before.bounds.top);

  return overlapX > 0 && overlapY > 0 && (overlapX * overlapY) / area > 0.5;
}

export function findById(nodes, resourceId) {
  return nodes.find((node) => isVisible(node) && isTextField(node) && node.resourceId === resourceId);
}

export function focusedField(nodes) {
  return nodes.find((node) => node.focused && isTextField(node));
}

function contains(outer, inner) {
  return (
    outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
  );
}

// The text listing skips layout wrappers (no text or description, not clickable, not a field) and labels that only
// repeat the clickable element around them, such as the "1" inside a digit button. `--json` keeps every node.
export function listedNodes(nodes) {
  const visible = nodes.filter(isVisible);
  const clickable = visible.filter((node) => node.clickable);

  return visible.filter((node) => {
    if (node.clickable || isTextField(node)) return true;

    const label = collapseWhitespace(node.text) || collapseWhitespace(node.contentDesc);

    if (label === "") return false;

    return !clickable.some((parent) => contains(parent.bounds, node.bounds) && nodeLabel(parent) === label);
  });
}

export function formatNode(node) {
  const point = center(node.bounds);
  const flags = `${node.clickable ? "c" : " "}${isTextField(node) ? "e" : " "}${node.checked ? "x" : " "}`;

  return `${point.x},${point.y} [${flags}] ${nodeDetail(node).slice(0, 200)}`;
}

export function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function toJson(nodes) {
  return JSON.stringify(
    nodes.filter(isVisible).map((node) => ({
      text: node.text,
      contentDesc: node.contentDesc,
      resourceId: node.resourceId,
      className: node.className,
      clickable: node.clickable,
      focused: node.focused,
      checked: node.checked,
      bounds: node.bounds,
      center: center(node.bounds),
    })),
    null,
    2,
  );
}


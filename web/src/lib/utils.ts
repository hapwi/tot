import { createCn } from "cn/config";

// Tot's own type tokens (see @theme in index.css) are font sizes. Without this, the merge reads
// `text-ui` or `text-body` as a text color and drops it whenever a real color sits beside it.
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: ["ui-2xs", "ui-xs", "ui", "body"] }] } },
});

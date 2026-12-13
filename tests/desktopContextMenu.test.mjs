import assert from "node:assert/strict";
import test from "node:test";

import { installDesktopContextMenuGuard } from "../src/desktopContextMenu.ts";

test("桌面右键守卫只阻止 WebView 默认菜单，并保留事件传播", () => {
  let listener;
  let addCapture;
  let removedListener;
  let removeCapture;
  let prevented = false;
  const target = {
    addEventListener(type, nextListener, capture) {
      assert.equal(type, "contextmenu");
      listener = nextListener;
      addCapture = capture;
    },
    removeEventListener(type, nextListener, capture) {
      assert.equal(type, "contextmenu");
      removedListener = nextListener;
      removeCapture = capture;
    },
  };

  const cleanup = installDesktopContextMenuGuard(target);
  listener({
    preventDefault() {
      prevented = true;
    },
  });

  assert.equal(prevented, true);
  assert.equal(addCapture, true);

  cleanup();
  assert.equal(removedListener, listener);
  assert.equal(removeCapture, true);
});

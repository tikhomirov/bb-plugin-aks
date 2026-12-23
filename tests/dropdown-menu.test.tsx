// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";

function Harness({ onAncestorMouseDown }: { onAncestorMouseDown: () => void }) {
  const [value, setValue] = useState("off");
  return (
    <div onMouseDown={onAncestorMouseDown}>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button">open</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label="menu">
          <DropdownMenuRadioGroup value={value} onValueChange={setValue}>
            <DropdownMenuRadioItem value="verifier">verifier</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

describe("DropdownMenu", () => {
  it("keeps mousedown inside portaled menu content away from composer ancestors", async () => {
    installTestPluginRuntime();
    const onAncestorMouseDown = vi.fn();
    const view = render(<Harness onAncestorMouseDown={onAncestorMouseDown} />);
    try {
      fireEvent.pointerDown(screen.getByRole("button", { name: "open" }), {
        button: 0,
        ctrlKey: false,
      });
      const item = await screen.findByRole("menuitemradio", { name: "verifier" });
      fireEvent.mouseDown(item);
      expect(onAncestorMouseDown).not.toHaveBeenCalled();
      fireEvent.click(item);
      expect(item.getAttribute("aria-checked")).toBe("true");
    } finally {
      view.unmount();
    }
  });
});

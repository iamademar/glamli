import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useUploadCollection } from "../useUploadCollection";

/** A File with a controllable size + lastModified so keys are distinct. */
function mk(name: string, size = 10, lastModified = 1): File {
  const f = new File([new Uint8Array(size)], name, { type: "text/csv" });
  Object.defineProperty(f, "lastModified", { value: lastModified, configurable: true });
  return f;
}
const noteFile = (name: string, size = 10, lastModified = 1): File => {
  const f = new File([new Uint8Array(size)], name, { type: "text/plain" });
  Object.defineProperty(f, "lastModified", { value: lastModified, configurable: true });
  return f;
};

describe("useUploadCollection", () => {
  it("auto-picks the biggest data file and ignores dupes", () => {
    const { result } = renderHook(() => useUploadCollection());
    const small = mk("small.csv", 10, 1);
    const big = mk("big.csv", 100, 2);

    act(() => result.current.add([small, big]));
    expect(result.current.chosen?.file).toBe(big);
    expect(result.current.dataFiles).toHaveLength(2);

    // Re-adding the same file is a no-op (deduped by key).
    act(() => result.current.add([big]));
    expect(result.current.dataFiles).toHaveLength(2);
  });

  it("classifies notes and skips, exposing selectors", () => {
    const { result } = renderHook(() => useUploadCollection());
    act(() =>
      result.current.add([mk("d.csv", 10, 1), mk("readme.md", 5, 2), mk("photo.png", 5, 3)]),
    );
    expect(result.current.dataFiles).toHaveLength(1);
    expect(result.current.noteFiles).toHaveLength(1);
    expect(result.current.skipFiles).toHaveLength(1);
    expect(result.current.primaryNote?.file.name).toBe("readme.md");
    expect(result.current.canContinue).toBe(true);
  });

  it("replace with prefer:data lands the choice on the just-added data file", () => {
    const { result } = renderHook(() => useUploadCollection());
    const first = mk("first.csv", 100, 1);
    act(() => result.current.add([first]));
    const replacement = mk("second.csv", 5, 2); // smaller — must still win via prefer

    act(() => result.current.add([replacement], { replaceKey: result.current.chosenKey!, prefer: "data" }));
    expect(result.current.chosen?.file).toBe(replacement);
    expect(result.current.dataFiles.map((d) => d.file.name)).toEqual(["second.csv"]);
  });

  it("removing the chosen file re-picks the next biggest", () => {
    const { result } = renderHook(() => useUploadCollection());
    const a = mk("a.csv", 100, 1);
    const b = mk("b.csv", 50, 2);
    act(() => result.current.add([a, b]));
    expect(result.current.chosen?.file).toBe(a);

    act(() => result.current.remove(result.current.chosenKey!));
    expect(result.current.chosen?.file).toBe(b);
  });

  it("chooseData switches the chosen data file; clear empties everything", () => {
    const { result } = renderHook(() => useUploadCollection());
    const a = mk("a.csv", 100, 1);
    const b = mk("b.csv", 50, 2);
    act(() => result.current.add([a, b]));
    const bKey = result.current.dataFiles.find((d) => d.file === b)!.key;

    act(() => result.current.chooseData(bKey));
    expect(result.current.chosen?.file).toBe(b);

    act(() => result.current.clear());
    expect(result.current.hasAnything).toBe(false);
    expect(result.current.chosen).toBeNull();
  });

  it("auto-picks the biggest note as primaryNote and lets chooseNote switch it", () => {
    const { result } = renderHook(() => useUploadCollection());
    const big = noteFile("big.txt", 100, 1);
    const small = noteFile("small.md", 10, 2);
    act(() => result.current.add([mk("d.csv", 20, 3), big, small]));

    expect(result.current.primaryNote?.file).toBe(big);
    const smallKey = result.current.noteFiles.find((n) => n.file === small)!.key;
    act(() => result.current.chooseNote(smallKey));
    expect(result.current.primaryNote?.file).toBe(small);

    // chooseNote must reject a data key (wrong role).
    act(() => result.current.chooseNote(result.current.chosenKey!));
    expect(result.current.primaryNote?.file).toBe(small);
  });

  it("removing the chosen note re-picks the next biggest note", () => {
    const { result } = renderHook(() => useUploadCollection());
    const big = noteFile("big.txt", 100, 1);
    const small = noteFile("small.md", 10, 2);
    act(() => result.current.add([mk("d.csv", 20, 3), big, small]));
    expect(result.current.primaryNote?.file).toBe(big);

    act(() => result.current.remove(result.current.notesKey!));
    expect(result.current.primaryNote?.file).toBe(small);
  });

  it("declineNotes sets the flag; clear resets it", () => {
    const { result } = renderHook(() => useUploadCollection());
    act(() => result.current.add([mk("d.csv", 20, 1)]));
    act(() => result.current.declineNotes());
    expect(result.current.notesDeclined).toBe(true);

    act(() => result.current.clear());
    expect(result.current.notesDeclined).toBe(false);
  });
});

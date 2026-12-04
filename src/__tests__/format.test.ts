import { describe, expect, it } from "vitest";
import { formatBig } from "../format";
import { setLang } from "../i18n";

setLang("es");

describe("formatBig", () => {
  it("MB redondos bajo 1 GB y GB con coma decimal sobre él", () => {
    expect(formatBig(0)).toBe("vacía");
    expect(formatBig(500 * 1024)).toBe("menos de 1 MB");
    expect(formatBig(350 * 1024 * 1024)).toBe("350 MB");
    expect(formatBig(1.3 * 1024 * 1024 * 1024)).toBe("1,3 GB");
    expect(formatBig(2 * 1024 * 1024 * 1024)).toBe("2 GB");
  });
});

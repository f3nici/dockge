import { describe, it, expect } from "vitest";
import { formatInTimezone } from "../common/util-common";

describe("formatInTimezone", () => {
    // Perth is UTC+8 with no daylight saving, so the date moves at 16:00 UTC
    it("moves the date across midnight in the configured zone", () => {
        expect(formatInTimezone("2026-03-10T15:59:00Z", "Australia/Perth")).toBe("2026-03-10 23:59");
        expect(formatInTimezone("2026-03-10T16:00:00Z", "Australia/Perth")).toBe("2026-03-11 00:00");
    });

    it("rolls over a month end and a year end", () => {
        expect(formatInTimezone("2026-01-31T16:30:00Z", "Australia/Perth")).toBe("2026-02-01 00:30");
        expect(formatInTimezone("2026-02-28T16:00:00Z", "Australia/Perth", "YYYY-MM-DD")).toBe("2026-03-01");
        expect(formatInTimezone("2026-12-31T16:00:00Z", "Australia/Perth", "YYYY-MM-DD HH:mm:ss")).toBe("2027-01-01 00:00:00");
    });

    it("takes epoch milliseconds and Dates as well as ISO text", () => {
        const instant = Date.UTC(2026, 11, 28, 4, 5);
        expect(formatInTimezone(instant, "Australia/Perth")).toBe("2026-12-28 12:05");
        expect(formatInTimezone(new Date(instant), "UTC")).toBe("2026-12-28 04:05");
    });

    it("gives nothing for a missing or invalid time", () => {
        expect(formatInTimezone(null, "Australia/Perth")).toBe("");
        expect(formatInTimezone(undefined, "Australia/Perth")).toBe("");
        expect(formatInTimezone("not a date", "Australia/Perth")).toBe("");
    });

    it("still writes a time for an unknown zone", () => {
        expect(formatInTimezone("2026-03-10T16:00:00Z", "Not/AZone")).toMatch(/^2026-03-1[01] \d\d:\d\d$/);
    });
});

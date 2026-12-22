import { describe, expect, it } from "vitest";
import { daysLeft } from "./projects";

describe("daysLeft", () => {
  const day = 86_400_000;
  it("counts the day that has begun", () => {
    expect(daysLeft(30 * day, 0)).toBe("30 days left");
    expect(daysLeft(30 * day, 1)).toBe("30 days left");
    expect(daysLeft(30 * day, day)).toBe("29 days left");
    expect(daysLeft(day, 0)).toBe("1 day left");
  });

  it("never says that no time is left while the project is still there", () => {
    expect(daysLeft(day, day)).toBe("1 day left");
    expect(daysLeft(day, 2 * day)).toBe("1 day left");
  });
});

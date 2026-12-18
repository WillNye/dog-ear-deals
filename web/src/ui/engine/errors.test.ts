import { describe, expect, it } from "vitest";
import { engineError, engineErrorCode, engineErrorDetail } from "./errors";

describe("engine errors", () => {
  it("reads the code and detail from the contract's shape", () => {
    const e = engineError("invalid_criteria", "Enter a discount of at least 5%");
    expect(e.name).toBe("EngineError");
    expect(e.message).toBe("invalid_criteria: Enter a discount of at least 5%");
    expect(engineErrorCode(e)).toBe("invalid_criteria");
    expect(engineErrorDetail(e)).toBe("Enter a discount of at least 5%");
    expect(engineErrorCode(engineError("not_ready"))).toBe("not_ready");
    expect(engineErrorDetail(engineError("busy"))).toBeNull();
  });

  it("reads an error that crossed the worker boundary as a plain object", () => {
    expect(engineErrorCode({ name: "EngineError", message: "busy" })).toBe("busy");
  });

  it("finds no code in errors that aren't the engine's", () => {
    expect(engineErrorCode(new Error("That list no longer exists."))).toBeNull();
    expect(engineErrorCode(new TypeError("x is not a function"))).toBeNull();
    expect(engineErrorCode("boom")).toBeNull();
    expect(engineErrorCode(null)).toBeNull();
  });
});

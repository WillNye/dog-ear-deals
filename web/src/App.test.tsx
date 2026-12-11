import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import App from "./App";

test("renders the product name at the home route", () => {
  window.location.hash = "#/";
  render(<App />);
  expect(screen.getByRole("heading", { name: "Dog-Ear Deals" })).toBeTruthy();
  expect(screen.getByText("Coming soon")).toBeTruthy();
});

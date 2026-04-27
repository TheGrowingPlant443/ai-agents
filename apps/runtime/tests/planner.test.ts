import { describe, expect, it } from "vitest";
import { planTasksForGoal } from "../src/planner";

describe("manager planner", () => {
  it("creates a dependency-linked task plan for a software goal", () => {
    const tasks = planTasksForGoal("Build a web application for customer orders");

    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((task) => task.title && task.description && task.acceptanceCriteria.length > 0)).toBe(true);
    expect(tasks.some((task) => task.complexity === "difficult")).toBe(true);
    expect(tasks.some((task) => (task.dependsOnTitles?.length ?? 0) > 0)).toBe(true);
  });

  it("marks investment app planning as architecture-sensitive", () => {
    const [firstTask] = planTasksForGoal("Create an investment app");

    expect(firstTask?.architectureDecisionRequired).toBe(true);
    expect(firstTask?.title.toLowerCase()).toContain("investment");
  });
});

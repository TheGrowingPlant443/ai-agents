import type { PlannedTaskInput, TaskComplexity } from "@ai-team/contracts";

export function planTasksForGoal(goal: string): PlannedTaskInput[] {
  const normalized = goal.toLowerCase();
  const isInvestment = /\binvest|portfolio|stock|finance|budget\b/.test(normalized);
  const isGame = /\bgame|unity|unreal|godot|level|combat\b/.test(normalized);
  const isBlender = /\bblender|3d|animation|render|model\b/.test(normalized);

  const architectureTitle = isGame
    ? "Define game concept and project architecture"
    : isBlender
      ? "Define scene concept and production workflow"
      : isInvestment
        ? "Define investment app scope, data model, and safety boundaries"
        : "Define application architecture and success criteria";

  const implementationTitle = isGame
    ? "Implement first playable project slice"
    : isBlender
      ? "Create first project-local scene automation script"
      : isInvestment
        ? "Implement portfolio dashboard foundation"
        : "Implement core application foundation";

  const validationTitle = isGame
    ? "Create gameplay verification checklist"
    : isBlender
      ? "Review scene organization and render preview requirements"
      : isInvestment
        ? "Review financial calculations, privacy, and warnings"
        : "Add tests and validation workflow";

  return [
    {
      title: architectureTitle,
      description: `Turn the goal into a concrete project approach: ${goal}`,
      complexity: "difficult",
      priority: "high",
      architectureDecisionRequired: true,
      creativeDecisionRequired: isGame || isBlender,
      acceptanceCriteria: [
        "The project direction is explicit enough for worker tasks.",
        "Major architecture, safety, and dependency decisions are documented.",
        "Follow-up tasks can proceed without hidden prerequisites."
      ],
      requiredTools: ["task.comment"]
    },
    {
      title: "Inspect workspace and create project baseline",
      description: "Inspect the target folder, identify the existing stack, and create only the minimum safe project baseline needed for the goal.",
      complexity: "average",
      priority: "high",
      dependsOnTitles: [architectureTitle],
      acceptanceCriteria: [
        "Workspace state is summarized in the task notes.",
        "Project-local files or folders are proposed through the guarded tool bridge.",
        "No global machine settings are modified."
      ],
      requiredTools: ["workspace.read", "workspace.write", "shell.run", "git.status"]
    },
    {
      title: "Define contracts, interfaces, and task boundaries",
      description: "Define the public interfaces, data contracts, or asset/workflow boundaries needed by implementation workers.",
      complexity: complexityForDomain(isGame, isBlender),
      priority: "normal",
      dependsOnTitles: [architectureTitle],
      acceptanceCriteria: [
        "Contracts or boundaries are visible in docs, code, or task notes.",
        "Dependent implementation tasks have clear inputs and outputs.",
        "Any architecture uncertainty is escalated before implementation starts."
      ],
      requiredTools: ["workspace.write", "task.comment"]
    },
    {
      title: implementationTitle,
      description: "Build the first usable slice while staying within the project folder and respecting the accepted contracts.",
      complexity: "complex",
      priority: "high",
      dependsOnTitles: ["Inspect workspace and create project baseline", "Define contracts, interfaces, and task boundaries"],
      acceptanceCriteria: [
        "The implementation satisfies the core user-facing goal for the first slice.",
        "Changes are scoped to the project and attached to the task run.",
        "New follow-up tasks are suggested for unfinished work."
      ],
      requiredTools: ["workspace.write", "shell.run", "git.diff"]
    },
    {
      title: validationTitle,
      description: "Validate the first slice with tests, checks, review notes, or domain-specific acceptance criteria.",
      complexity: "average",
      priority: "normal",
      dependsOnTitles: [implementationTitle],
      acceptanceCriteria: [
        "Relevant tests or manual checks are recorded.",
        "Review comments are attached to the task.",
        "Missing tests, documentation, or follow-up work are identified."
      ],
      requiredTools: ["shell.run", "task.comment"]
    },
    {
      title: "Final manager review and follow-up planning",
      description: "Review the board, summarize completed work, and add deduped follow-up tasks for the next iteration.",
      complexity: "complex",
      priority: "normal",
      dependsOnTitles: [validationTitle],
      acceptanceCriteria: [
        "Completed work is summarized clearly.",
        "Blocked or deferred work has explicit next actions.",
        "The board is ready for another autonomous work cycle."
      ],
      requiredTools: ["task.comment"]
    }
  ];
}

function complexityForDomain(isGame: boolean, isBlender: boolean): TaskComplexity {
  return isGame || isBlender ? "complex" : "average";
}

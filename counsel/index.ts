// @global-legal/counsel — Project B Core Barrel Exports
// Strict unidirectional decoupling: Project A (`src/`) NEVER imports `counsel/`.

export * from "./schemas/index.js";
export * from "./ethics/gates.js";
export * from "./matter/store.js";
export {
  lintRoleScopeFile,
  lintRoleScopeRegistry,
  type RoleScopeLintResult,
  type RoleScopeLintViolation,
} from "./scripts/lint-role-scope.js";
export {
  parseSkillFrontmatter,
  validateSingleSkillDir,
  validateSkillsDirectory,
  type SkillValidationIssue,
  type ValidatedSkillSummary,
  type ValidateSkillsResult,
} from "./scripts/validate-skills.js";

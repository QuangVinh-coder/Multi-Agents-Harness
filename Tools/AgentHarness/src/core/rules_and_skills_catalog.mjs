/**
 * Core ghép danh mục luật và kỹ năng để engine hiển thị khi Owner mở dự án.
 * Mục trùng tên giữ khóa riêng theo nguồn, cùng chính sách ưu tiên luật dự án cho nghiệp vụ riêng.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';

// Khóa từng mục và cả danh sách để danh mục dùng chung không bị sửa sau khi nạp.
function coreEntries(entries) {
  return Object.freeze(entries.map(([name, summary]) => Object.freeze({ name, summary, source: 'HARNESS_CORE' })));
}

export const GLOBAL_CORE_RULES = coreEntries([
  ['company-workflow.md', 'Defines roles, authorization and independent review.'],
  ['team-workflow.md', 'Coordinates assignments, reviews and handoffs.'],
  ['evidence-and-claims.md', 'Matches claims to reproducible evidence.'],
  ['secure-coding.md', 'Sets secure coding and verification practices.'],
  ['review-scorecard.md', 'Defines shared review criteria.'],
  ['codex-execution-contract.md', 'Defines executor responsibilities and acceptance checks.'],
  ['error-ledger.md', 'Records confirmed regressions and prevention measures.'],
  ['owner-dialogue-log.md', 'Records owner decisions and approvals.'],
]);

export const GLOBAL_CORE_SKILLS = coreEntries([
  ['agent-orchestrate', 'Coordinates agent roles and approvals.'],
  ['agent-plan', 'Plans scoped and verifiable changes.'],
  ['agent-plan-executor', 'Implements approved plans and captures evidence.'],
  ['agent-qa-tester', 'Verifies behavior against acceptance criteria.'],
  ['agent-review-scorecard', 'Reviews changes against the shared scorecard.'],
  ['agent-scorecard-repair', 'Addresses findings within approved scope.'],
  ['agent-handoff', 'Documents ownership, evidence and remaining work.'],
  ['agent-research', 'Collects and evaluates sources.'],
  ['secure-coding-self-check', 'Checks implementation security boundaries.'],
  ['systematic-debugging', 'Identifies the cause of observed failures.'],
  ['karpathy-guidelines', 'Keeps implementation focused and verifiable.'],
]);

/**
 * Đọc kỹ năng ở thư mục con trực tiếp, bỏ qua thư mục bị lọc hoặc thiếu `SKILL.md`.
 * @param directory Thư mục kỹ năng cá nhân; giá trị rỗng hoặc lỗi đọc trả danh sách trống.
 * @returns Các mục kỹ năng hợp lệ theo thứ tự chữ cái.
 */
function readUserSkills(directory) {
  if (!directory) return [];
  try {
    // Chỉ tìm kỹ năng ở cấp con trực tiếp của thư mục cá nhân. Bỏ qua mục thiếu SKILL.md.
    return fileSystem.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !/unity|fusion|plastic[-_]?scm|do[-_ ]?an[-_ ]?3/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .flatMap((name) => {
        try {
          const info = fileSystem.statSync(filePath.join(directory, name, 'SKILL.md'));
          if (!info.isFile()) return [];
          return [{ name, source: 'USER_GLOBAL' }];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/**
 * Chuẩn hóa danh mục theo nguồn và giữ riêng các mục dự án trùng tên với mục lõi.
 * @param core Danh mục dùng chung cần ghép.
 * @param project Danh mục do dự án cung cấp.
 * @param inheritGlobalCore true để ghép danh mục lõi và tính các tên trùng.
 * @returns Các danh sách global, local, merged và overlaps.
 */
function mergeEntries(core, project, inheritGlobalCore) {
  const localEntries = project.map((entry) => {
    if (typeof entry === 'string') return { name: entry, source: 'PROJECT_LOCAL' };
    return { name: entry.name, summary: entry.summary, source: 'PROJECT_LOCAL' };
  });
  const globalNames = new Set(core.map(({ name }) => name.toLowerCase()));
  const overlaps = [...new Set(localEntries.map(({ name }) => name.toLowerCase())
    .filter((name) => inheritGlobalCore && globalNames.has(name)))].sort();
  const overlapNames = new Set(overlaps);
  // Gắn khóa nguồn và cờ trùng để giao diện phân biệt các mục cùng tên.
  const decorate = (entry, namespace) => ({
    ...entry, key: namespace + '/' + entry.name, overlap: overlapNames.has(entry.name.toLowerCase()),
  });
  const global = core.map((entry) => decorate(entry, entry.source === 'USER_GLOBAL' ? 'user' : 'core'));
  const local = localEntries.map((entry) => decorate(entry, 'project'));
  return { global, local, merged: inheritGlobalCore ? [...global, ...local] : local, overlaps };
}

/**
 * Gộp danh mục luật và kỹ năng trong bộ nhớ để giữ nguyên tệp của dự án.
 * @param [options.inheritGlobalCore=true] Cho hiện cả mục dùng chung và kỹ năng cá nhân trong danh sách gộp.
 * @param [options.userGlobalSkillsDir] Nơi đọc danh mục kỹ năng cá nhân nếu có.
 * @returns Ba danh mục theo nguồn và danh sách tên trùng khi bật kế thừa.
 */
export function mergeRulesAndSkills({
  projectRules = [], projectSkills = [], inheritGlobalCore = true, userGlobalSkillsDir = null,
} = {}) {
  const skills = mergeEntries([...GLOBAL_CORE_SKILLS, ...readUserSkills(userGlobalSkillsDir)], projectSkills, inheritGlobalCore);
  const rules = mergeEntries(GLOBAL_CORE_RULES, projectRules, inheritGlobalCore);
  return {
    inheritGlobalCore,
    globalCore: { rules: rules.global, skills: skills.global },
    projectLocal: { rules: rules.local, skills: skills.local },
    merged: { rules: rules.merged, skills: skills.merged },
    overlapRules: rules.overlaps,
    overlapSkills: skills.overlaps,
    conflictPolicy: 'KEEP_BOTH_PROJECT_PRECEDENCE_FOR_DOMAIN',
  };
}


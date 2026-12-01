/**
 * Core ghép danh mục luật và kỹ năng để engine hiển thị khi Owner mở dự án.
 * Mục trùng tên giữ khóa riêng theo nguồn, cùng chính sách ưu tiên luật dự án cho nghiệp vụ riêng.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRootDirectory = filePath.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));

// Khóa từng mục và cả danh sách để danh mục dùng chung không bị sửa sau khi nạp.
function coreEntries(entries) {
  return Object.freeze(entries.map(([name, summary]) => Object.freeze({ name, summary, source: 'HARNESS_CORE' })));
}

const BUNDLED_FALLBACK_RULES = [
  ['INDEX.md', 'Mục lục bộ luật dùng chung của Multi-Agents-Harness.'],
  ['code-audit.md', 'Quy trình review/audit code: finding contract, severity, verdict.'],
  ['codex-execution-contract.md', 'Hợp đồng thực thi CE-00..CE-10 cho Executor và tiêu chí nghiệm thu đo được.'],
  ['coding-convention.md', 'Chuẩn đặt tên không viết tắt, tổ chức module JavaScript của Agent Harness.'],
  ['company-workflow.md', 'Quy trình Company Mode, phân vai, QA, quyền duyệt revision và tích hợp dưới một khóa.'],
  ['control-plane-governance.md', 'Thẩm quyền quyết định, cấu hình model/effort và điều phối subagent.'],
  ['control-plane-security.md', 'An toàn cho hook, cấu hình, skill và nội dung bên thứ ba.'],
  ['documentation-cleanup.md', 'Quyền bảo trì luật, skill, tài liệu và dọn nội dung lỗi thời.'],
  ['error-ledger.md', 'Cổng trước khi báo xong và sổ lỗi tái diễn có bằng chứng.'],
  ['evidence-and-claims.md', 'Nhãn bằng chứng và kỷ luật phát biểu đã/chưa kiểm chứng.'],
  ['executor-ide-safety.md', 'Ranh giới workspace, khóa ghi, Git và an toàn cho Executor/Orchestrator.'],
  ['owner-dialogue-log.md', 'Sổ ghi nguyên văn yêu cầu, quyết định và phản hồi của Owner.'],
  ['review-scorecard.md', 'Bảng chấm G1–G10 theo stack dự án, bằng chứng, phạm vi và AC.'],
  ['risk-register.md', 'Sổ rủi ro sống docs/RISK_REGISTER.md và quy tắc mở/đóng rủi ro.'],
  ['secure-coding.md', 'Kiểm đầu vào, phân quyền, bí mật, lỗi và tài nguyên tại các ranh giới.'],
  ['team-workflow.md', 'Phân vai, khóa ghi qua STATUS, nhánh ảo, Gates 0–7 và tách phiên.'],
  ['vietnamese-comment-standard.md', 'Chuẩn chú thích tiếng Việt tự nhiên, tinh gọn cho mã nguồn Harness.'],
];

const BUNDLED_FALLBACK_SKILLS = [
  ['agent-documentation-cleanup', 'Bảo trì luật, skill và tài liệu Harness theo nguồn đã duyệt.'],
  ['agent-handoff', 'Tạo, cập nhật, khôi phục và đóng hồ sơ handoff của Harness.'],
  ['agent-orchestrate', 'Điều phối ticket Company, giao việc, nhận kết quả QA/CTO và bàn giao.'],
  ['agent-plan', 'Lập Plan và Plan fix theo Gates 0–7, bằng chứng và AC đo được.'],
  ['agent-plan-executor', 'Thực thi Plan trong phạm vi đã cấp, xác minh hành vi và bàn giao.'],
  ['agent-qa-tester', 'Kiểm định độc lập ứng viên theo Threat Tier A/B/C và giữ Frozen Finding Set.'],
  ['agent-research', 'Khảo sát hiện trạng trước khi lập Plan và rà độc lập Plan ở Gate 7.'],
  ['agent-review-scorecard', 'Chấm bảng điểm G1–G10 và xác nhận bằng chứng đúng revision.'],
  ['agent-scorecard-repair', 'Sửa finding G1–G10 trong phạm vi được duyệt và lưu bằng chứng.'],
  ['ai-skill-technical-report-simplifier', 'Chuyển báo cáo kỹ thuật thành bản Markdown dễ hiểu cho Owner.'],
  ['humanizer', 'Chỉnh văn phong tài liệu tự nhiên, bỏ câu chữ khuôn mẫu AI.'],
  ['secure-coding-self-check', 'Tự kiểm ranh giới dữ liệu, quyền, tiến trình và tài nguyên.'],
  ['vietnamese-code-comments', 'Rà chuẩn tên đầy đủ không viết tắt và chú thích tiếng Việt.'],
];

/** Trích tóm tắt ngắn từ frontmatter description hoặc tiêu đề đầu tiên của tệp Markdown. */
function extractMarkdownSummary(fileAbsolutePath, fallbackSummary) {
  try {
    const content = fileSystem.readFileSync(fileAbsolutePath, 'utf8');
    const frontmatterMatch = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(content);
    if (frontmatterMatch) {
      const descriptionMatch = /^description:\s*(.+)$/mu.exec(frontmatterMatch[1]);
      if (descriptionMatch) {
        return descriptionMatch[1].trim().replace(/^["']|["']$/gu, '');
      }
    }
    const headingMatch = /^#\s+(.+)$/mu.exec(content);
    if (headingMatch) return headingMatch[1].trim();
  } catch {
    // Dùng bản tóm tắt dự phòng nếu không đọc được tệp nguồn.
  }
  return fallbackSummary;
}

/** Quét động toàn bộ luật lõi trong .agents/rules, dùng danh sách dự phòng khi chạy bản Portable không có .agents. */
function loadGlobalCoreRules() {
  const fallbackByName = new Map(BUNDLED_FALLBACK_RULES);
  const rulesDirectory = filePath.join(repositoryRootDirectory, '.agents', 'rules');
  try {
    if (fileSystem.existsSync(rulesDirectory) && fileSystem.statSync(rulesDirectory).isDirectory()) {
      const discovered = fileSystem.readdirSync(rulesDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => entry.name)
        .sort()
        .map((ruleFileName) => [
          ruleFileName,
          extractMarkdownSummary(
            filePath.join(rulesDirectory, ruleFileName),
            fallbackByName.get(ruleFileName) ?? 'Luật dùng chung của Multi-Agents-Harness.',
          ),
        ]);
      if (discovered.length > 0) return coreEntries(discovered);
    }
  } catch {
    // Bản Portable tách độc lập có thể không đính kèm thư mục .agents.
  }
  return coreEntries(BUNDLED_FALLBACK_RULES);
}

/** Quét động toàn bộ kỹ năng lõi trong .agents/skills, giữ danh sách dự phòng cho bản Portable. */
function loadGlobalCoreSkills() {
  const fallbackByName = new Map(BUNDLED_FALLBACK_SKILLS);
  const skillsDirectory = filePath.join(repositoryRootDirectory, '.agents', 'skills');
  try {
    if (fileSystem.existsSync(skillsDirectory) && fileSystem.statSync(skillsDirectory).isDirectory()) {
      const discovered = fileSystem.readdirSync(skillsDirectory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
        .flatMap((skillName) => {
          const skillDocumentPath = filePath.join(skillsDirectory, skillName, 'SKILL.md');
          try {
            if (!fileSystem.statSync(skillDocumentPath).isFile()) return [];
            return [[
              skillName,
              extractMarkdownSummary(
                skillDocumentPath,
                fallbackByName.get(skillName) ?? 'Kỹ năng dùng chung của Multi-Agents-Harness.',
              ),
            ]];
          } catch {
            return [];
          }
        });
      if (discovered.length > 0) return coreEntries(discovered);
    }
  } catch {
    // Bản Portable tách độc lập dùng danh sách dự phòng.
  }
  return coreEntries(BUNDLED_FALLBACK_SKILLS);
}

export const GLOBAL_CORE_RULES = loadGlobalCoreRules();
export const GLOBAL_CORE_SKILLS = loadGlobalCoreSkills();

/** Cho biết dự án đích có sử dụng stack Unity hoặc Plastic SCM để giữ nguyên skill chuyên biệt tương ứng. */
function isUnityOrPlasticProject({ projectStacks = [], projectVersionControl = null } = {}) {
  const normalizedStacks = Array.isArray(projectStacks)
    ? projectStacks.map((stackName) => String(stackName).toLowerCase())
    : [];
  const normalizedVersionControl = typeof projectVersionControl === 'string'
    ? projectVersionControl.toLowerCase()
    : '';
  return normalizedStacks.includes('unity') || normalizedVersionControl === 'plastic';
}

/**
 * Đọc kỹ năng ở thư mục con trực tiếp, chỉ lọc kỹ năng chuyên biệt Unity/Plastic khi dự án đích không dùng stack đó.
 * @param directory Thư mục kỹ năng cá nhân; giá trị rỗng hoặc lỗi đọc trả danh sách trống.
 * @param options Stack và VCS của dự án đang mở để không ẩn nhầm skill của dự án Unity.
 * @returns Các mục kỹ năng hợp lệ theo thứ tự chữ cái.
 */
function readUserSkills(directory, { projectStacks = [], projectVersionControl = null } = {}) {
  if (!directory) return [];
  const keepUnitySkills = isUnityOrPlasticProject({ projectStacks, projectVersionControl });
  try {
    // Chỉ tìm kỹ năng ở cấp con trực tiếp của thư mục cá nhân. Bỏ qua mục thiếu SKILL.md.
    return fileSystem.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => {
        if (!entry.isDirectory()) return false;
        if (/do[-_ ]?an[-_ ]?3/i.test(entry.name)) return false;
        if (!keepUnitySkills && /unity|fusion|plastic[-_]?scm/i.test(entry.name)) return false;
        return true;
      })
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
 * @param [options.projectStacks] Danh sách stack nhận diện của dự án đang mở (vd: ['unity']).
 * @param [options.projectVersionControl] Công cụ quản lý mã nguồn của dự án đang mở (vd: 'plastic').
 * @returns Ba danh mục theo nguồn và danh sách tên trùng khi bật kế thừa.
 */
export function mergeRulesAndSkills({
  projectRules = [], projectSkills = [], inheritGlobalCore = true, userGlobalSkillsDir = null,
  projectStacks = [], projectVersionControl = null,
} = {}) {
  const userSkills = readUserSkills(userGlobalSkillsDir, { projectStacks, projectVersionControl });
  const skills = mergeEntries([...GLOBAL_CORE_SKILLS, ...userSkills], projectSkills, inheritGlobalCore);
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


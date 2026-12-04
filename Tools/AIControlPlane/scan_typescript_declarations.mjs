/** Đọc AST của frontend để kiểm tên khai báo, cú pháp và các đường thực thi không an toàn. */
import typescript from 'typescript';

const RAW_MARKUP_MEMBERS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML']);
const NAMED_DECLARATIONS = new Set([
  typescript.SyntaxKind.VariableDeclaration, typescript.SyntaxKind.BindingElement,
  typescript.SyntaxKind.Parameter, typescript.SyntaxKind.TypeParameter,
  typescript.SyntaxKind.NamedTupleMember,
  typescript.SyntaxKind.FunctionDeclaration, typescript.SyntaxKind.FunctionExpression,
  typescript.SyntaxKind.ClassDeclaration, typescript.SyntaxKind.ClassExpression,
  typescript.SyntaxKind.TypeAliasDeclaration, typescript.SyntaxKind.InterfaceDeclaration,
  typescript.SyntaxKind.EnumDeclaration, typescript.SyntaxKind.EnumMember, typescript.SyntaxKind.ModuleDeclaration,
  typescript.SyntaxKind.PropertyDeclaration, typescript.SyntaxKind.PropertySignature,
  typescript.SyntaxKind.MethodDeclaration, typescript.SyntaxKind.MethodSignature,
  typescript.SyntaxKind.GetAccessor, typescript.SyntaxKind.SetAccessor,
  typescript.SyntaxKind.PropertyAssignment, typescript.SyntaxKind.ShorthandPropertyAssignment,
  typescript.SyntaxKind.ImportClause, typescript.SyntaxKind.NamespaceImport,
  typescript.SyntaxKind.ImportSpecifier, typescript.SyntaxKind.ImportEqualsDeclaration,
  typescript.SyntaxKind.NamespaceExport, typescript.SyntaxKind.ExportSpecifier, typescript.SyntaxKind.JsxAttribute,
]);

/** Lấy tên tĩnh từ định danh, chuỗi hoặc khóa tính bằng hằng chuỗi. */
function readStaticName(name) {
  if (!name) return null;
  if (typescript.isComputedPropertyName(name)) {
    return typescript.isStringLiteralLike(name.expression) ? name.expression.text : null;
  }
  return typescript.isIdentifier(name) || typescript.isPrivateIdentifier(name) || typescript.isStringLiteralLike(name)
    ? name.text : null;
}

/** Lấy kiểu thật bên trong một hoặc nhiều cặp ngoặc. */
function unwrapType(type) {
  while (typescript.isParenthesizedTypeNode(type)) type = type.type;
  return type;
}

/**
 * Báo lỗi theo AST và chuyển từng import tĩnh cho bộ quét ranh giới module.
 * @param {object} options Đường dẫn, mã nguồn, hàm kiểm tên và hàm nhận các kết quả.
 */
export function scanTypeScriptDeclarations({ relativePath, sourceText, findForbiddenAbbreviationSegment, report,
  inspectImport, checkAbbreviations }) {
  const scriptKind = relativePath.endsWith('.tsx') ? typescript.ScriptKind.TSX :
    relativePath.endsWith('.ts') ? typescript.ScriptKind.TS : typescript.ScriptKind.JS;
  const sourceFile = typescript.createSourceFile(relativePath, sourceText, typescript.ScriptTarget.Latest, true, scriptKind);
  const lineAt = (position) => sourceFile.getLineAndCharacterOfPosition(position).line + 1;
  for (const diagnostic of sourceFile.parseDiagnostics) {
    report(lineAt(diagnostic.start ?? 0), 'JSCC-SYNTAX', typescript.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  }
  if (sourceFile.parseDiagnostics.length) return;

  /** So tên tự đặt với danh mục BR-026 của bộ quét chung. */
  function inspectName(name, position) {
    if (!checkAbbreviations) return;
    const segment = findForbiddenAbbreviationSegment(name);
    if (segment) report(lineAt(position), 'JSCC-NO-ABBREVIATION',
      `Tên tự định nghĩa "${name}" chứa viết tắt bị cấm "${segment}" (BR-026).`);
  }

  const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1).replace(/(?:\.d)?\.[^.]+$/u, '');
  inspectName(fileName, 0);

  /** Kiểm nút hiện tại rồi duyệt các nút con, gồm binding bên trong object và array. */
  function visit(node) {
    const position = node.getStart(sourceFile);
    const line = lineAt(position);
    if (NAMED_DECLARATIONS.has(node.kind)) {
      // BindingElement.name là tên cục bộ. propertyName giữ khóa ngoài, ví dụ used_pct.
      const isUnaliasedExport = typescript.isExportSpecifier(node) && !node.propertyName;
      const isExternalAssignmentKey = typescript.isPropertyAssignment(node) && typescript.isAssignmentTarget(node.parent);
      if (node.name && !isUnaliasedExport && !isExternalAssignmentKey) {
        inspectName(readStaticName(node.name), node.name.getStart(sourceFile));
      }
    }
    if (node.kind === typescript.SyntaxKind.AnyKeyword) {
      report(line, 'JSCC-NO-EXPLICIT-ANY', 'Dùng unknown và kiểm dữ liệu trước khi sử dụng.');
    }
    if ((typescript.isJsxAttribute(node) || typescript.isPropertyAssignment(node) ||
        typescript.isShorthandPropertyAssignment(node)) &&
        readStaticName(node.name) === 'dangerouslySetInnerHTML') {
      report(line, 'JSCC-UNSAFE-JSX-HTML', 'JSX không được chèn HTML thô.');
    }
    if (typescript.isAsExpression(node) || typescript.isTypeAssertionExpression(node)) {
      const inner = typescript.skipOuterExpressions(node.expression, typescript.OuterExpressionKinds.Parentheses);
      if ((typescript.isAsExpression(inner) || typescript.isTypeAssertionExpression(inner)) &&
          unwrapType(inner.type).kind === typescript.SyntaxKind.UnknownKeyword) {
        report(line, 'JSCC-UNSAFE-DOUBLE-ASSERTION', 'Kiểm dữ liệu unknown trước khi thu hẹp kiểu.');
      }
    }
    if (typescript.isPropertyAssignment(node) && readStaticName(node.name) === 'shell' &&
        node.initializer.kind === typescript.SyntaxKind.TrueKeyword) {
      report(line, 'JSCC-NO-SHELL-TRUE', 'Dùng shell: true khi tạo tiến trình.');
    }
    if (typescript.isPropertyAccessExpression(node) || typescript.isElementAccessExpression(node)) {
      const member = typescript.isPropertyAccessExpression(node) ? readStaticName(node.name) :
        typescript.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if (RAW_MARKUP_MEMBERS.has(member)) report(line, 'JSCC-NO-RAW-HTML', 'Dùng API chèn HTML thô: ' + member);
    }
    if (typescript.isCallExpression(node) || typescript.isNewExpression(node)) {
      const callee = typescript.skipOuterExpressions(node.expression);
      let calledName = readStaticName(callee);
      if (typescript.isPropertyAccessExpression(callee)) calledName = readStaticName(callee.name);
      if (typescript.isElementAccessExpression(callee) && typescript.isStringLiteralLike(callee.argumentExpression)) {
        calledName = callee.argumentExpression.text;
      }
      if (calledName === 'eval' || calledName === 'Function') {
        report(line, 'JSCC-NO-DYNAMIC-CODE', 'Không biên dịch mã JavaScript từ chuỗi.');
      }
      if ((callee.kind === typescript.SyntaxKind.ImportKeyword || calledName === 'require') && node.arguments?.[0] &&
          typescript.isStringLiteralLike(node.arguments[0])) inspectImport(node.arguments[0].text, line);
    }
    if ((typescript.isImportDeclaration(node) || typescript.isExportDeclaration(node)) &&
        node.moduleSpecifier && typescript.isStringLiteralLike(node.moduleSpecifier)) {
      inspectImport(node.moduleSpecifier.text, line);
    }
    if (typescript.isExternalModuleReference(node) && node.expression && typescript.isStringLiteralLike(node.expression)) {
      inspectImport(node.expression.text, line);
    }
    typescript.forEachChild(node, visit);
  }
  visit(sourceFile);
}

'use strict';
// Bash allowlist/denylist for code employees (cwd = project folder, never PowerShell). Used by runOnce in server.js.
// node and the Java toolchain (java, javac, jar, mvn/gradle and their ./mvnw ./gradlew wrappers) run without admin.
const SAFE = ['node', 'npm test', 'npm run', 'npm ci', 'npm install', 'npm i', 'npm add', 'npm exec', 'npm ls', 'npx',
  'java', 'javac', 'jar', 'mvn', 'gradle', './mvnw', './gradlew', 'mvnw', 'gradlew', 'mvnw.cmd', 'gradlew.bat',
  'python', 'python3', 'py', 'pytest', 'pip install', 'pip3 install', 'flutter test', 'flutter analyze', 'flutter pub get', 'dart analyze', 'dart test', 'tsc', 'git status', 'ls', 'dir', 'echo', 'mkdir', 'cp', 'mv', 'pwd', 'wc', 'test', 'cd', 'sqlite3', 'psql', 'gh repo create', 'git init', 'git add', 'git -c'];
const BAD = ['git push', 'git remote', 'curl', 'wget', 'ssh', 'scp', 'sudo', 'rm -rf /', 'rm -rf ~', 'rmdir /s', 'del /s', 'format', 'shutdown', 'reg ', 'npm publish', 'npm -g', 'npm install -g', 'pip install --user', 'powershell', 'pwsh', 'git config', 'git credential', 'rm -rf', 'chmod', 'chown', 'nc', 'netcat', 'ftp', 'telnet', 'certutil', 'bitsadmin', 'cmdkey', 'schtasks', 'taskkill', 'kill', 'node -e', 'node --eval', 'node --print', 'node -p', 'python -u -c', 'python3 -u -c', 'py -c', 'pip3 install --user', 'python -c', 'python3 -c',
  'java -jar /', 'mvn deploy', 'mvn release', 'gradle publish', './gradlew publish', 'gradlew publish', 'mvn -s', 'mvn --settings', 'jshell'];
// git log/git diff are not allowed either (they would print the secret file from history/local edits).
// cat/type/head/tail/grep/sort are not allowed: the Read and Grep tools do that, and they go through the guard hook.
const fmt = (l) => l.map((c) => `Bash(${c}:*)`).join(',');
// The office may run on its own portable node (not on PATH). Employees' shell must find node/npm/npx, so the folder of
// the running node is put first on PATH (Windows keeps the variable as "Path"; never create a second spelling).
function withNodeOnPath(env, execPath = process.execPath, platform = process.platform) {
  const out = { ...env }; const sep = platform === 'win32' ? ';' : ':';
  const dir = execPath.replace(/[\\/][^\\/]*$/, '');
  if (!dir || dir === execPath) return out;
  const key = Object.keys(out).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const cur = String(out[key] || '');
  const have = cur.split(sep).some((x) => (platform === 'win32' ? x.toLowerCase() === dir.toLowerCase() : x === dir));
  if (!have) out[key] = dir + (cur ? sep + cur : '');
  return out;
}
module.exports = { withNodeOnPath, SAFE, BAD, SAFE_SH: fmt(SAFE), BAD_SH: fmt(BAD) };

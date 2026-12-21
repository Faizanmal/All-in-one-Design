const fs = require('node:fs');
const path = require('node:path');

const budgets = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../performance-budgets.json'), 'utf8'));
const reportDirectory = path.resolve(__dirname, '../artifacts/performance');
const migrationPath = path.join(reportDirectory, 'migration.json');
const lifecyclePath = path.join(reportDirectory, 'lifecycle.json');
if (!fs.existsSync(migrationPath) || !fs.existsSync(lifecyclePath)) {
  console.error('Performance evidence is incomplete. Run npm run test:performance first.');
  process.exit(1);
}

const report = {
  ...JSON.parse(fs.readFileSync(migrationPath, 'utf8')),
  ...JSON.parse(fs.readFileSync(lifecyclePath, 'utf8')),
  measured_at: new Date().toISOString(),
};
const gates = [
  ['Representative layer count', report.object_count >= budgets.minimum_objects, `${report.object_count} / ${budgets.minimum_objects} minimum`],
  ['Document size', report.source_bytes <= budgets.maximum_document_bytes, `${report.source_bytes} / ${budgets.maximum_document_bytes} bytes`],
  ['Document migration p95', report.migration_p95_ms <= budgets.maximum_migration_p95_ms, `${report.migration_p95_ms} / ${budgets.maximum_migration_p95_ms} ms`],
  ['Editable data round trip', report.data_round_trip === 'passed', report.data_round_trip],
  ['Repeated editor lifecycle', report.lifecycle_cycles === budgets.reopen_close_cycles && report.lifecycle_result === 'passed', `${report.lifecycle_cycles ?? 0} / ${budgets.reopen_close_cycles} cycles`],
  ['Disposed canvas instances', report.disposed_instances === budgets.reopen_close_cycles, `${report.disposed_instances ?? 0} / ${budgets.reopen_close_cycles}`],
  ['Retained Fabric listeners', report.retained_fabric_listeners === 0, `${report.retained_fabric_listeners ?? 'unknown'} retained`],
];

console.log('| Performance gate | Result | Measured |');
console.log('| --- | --- | --- |');
for (const [name, passed, measured] of gates) console.log(`| ${name} | ${passed ? 'PASS' : 'FAIL'} | ${measured} |`);
console.log(`\nFixture: ${report.fixture}; generated ${report.measured_at}`);
if (gates.some(([, passed]) => !passed)) process.exit(1);
fs.writeFileSync(path.join(reportDirectory, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`);

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const executable = process.env.OMNILAB_LCEDA_CLI || 'D:/Program Files/LCEDA-Pro/lceda-pro.exe';
const scripts = dirname(fileURLToPath(import.meta.url));
const fixture = dirname(scripts);
const artifacts = join(fixture, 'artifacts');
const projectName = 'jlc-555-breath';
const resume = process.env.OMNILAB_F555_RESUME;
if (resume && !/^[a-f0-9]{12}$/.test(resume)) throw new Error('Invalid F-555 run ID');
const runId = resume || randomBytes(6).toString('hex');
const projectSlug = projectName + '-' + runId;
const reportDir = join(artifacts, projectSlug);
const cliPath = (path) => path.replaceAll('\\', '/');

function withinFixture(path) {
  const subpath = relative(realpathSync(fixture), path);
  return subpath === '' || (!isAbsolute(subpath) && subpath.split(/[\\/]/)[0] !== '..');
}

function callCli(args, timeout = 120000) {
  const command = args.slice(0, args[0] === 'session' || args[0] === 'format' || args[0] === 'mode' ? 2 : 1).join(' ');
  let stdout;
  let processError;
  try {
    stdout = execFileSync(executable, args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      timeout,
    });
  } catch (error) {
    processError = error;
    stdout = error.stdout;
  }
  const output = stdout?.trim();
  let envelope;
  try {
    envelope = JSON.parse(output ?? '');
  } catch {
    const detail = processError?.stderr?.trim() || output ||
      (processError && (processError.code ?? processError.status)) || 'empty stdout';
    throw new Error(command + ' did not return a JSON envelope: ' + String(detail).slice(0, 600));
  }
  if (envelope?.ok !== true || processError) {
    const error = new Error(command + ' failed: ' + (envelope?.error?.code ?? processError?.status ?? 'INVALID_RESULT') +
      ' ' + (envelope?.error?.message ?? processError?.code ?? 'unexpected CLI response'));
    error.envelope = envelope;
    throw error;
  }
  return envelope.value;
}

function invoke(session, codeFile, args, timeBudget = 300000) {
  const command = ['invoke', '--session', session, '--code-file', cliPath(join(scripts, codeFile)),
    '--timeout', String(timeBudget)];
  if (args) command.push('--args', JSON.stringify(args));
  return callCli(command, timeBudget + 30000);
}

function writeJson(path, value) {
  const temporary = path + '.' + runId + '.tmp';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function childProjectDirs(roots) {
  return roots.flatMap((root) => readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => join(root, entry.name)));
}

function findOwnedProject(roots, previousDirs, description) {
  const matches = [];
  for (const dir of childProjectDirs(roots)) {
    if (previousDirs.has(dir.toLowerCase()) || !basename(dir).toLowerCase().includes(projectSlug)) continue;
    const manifests = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === '.eprj3');
    if (manifests.length !== 1) continue;
    const manifest = join(dir, manifests[0].name);
    try {
      const metadata = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
      if (metadata.format === 'folder' && metadata.content === description) matches.push({ dir, manifest, metadata });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  if (matches.length > 1) throw new Error('More than one new eprj3 manifest has this run marker');
  return matches[0];
}

function listSources(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in created project: ' + path);
    if (entry.isDirectory()) files.push(...listSources(path));
    else if (entry.isFile() && /\.(esch2|epcb2|epan2)$/i.test(entry.name)) files.push(path);
  }
  return files;
}

function validateProject(project) {
  const files = listSources(project.dir);
  const sources = files.map((file) => {
    const path = cliPath(relative(project.dir, file));
    try {
      const result = callCli(['format', 'validate', '--file', cliPath(file), '--fail-on-problem']);
      return { path, ok: result?.ok === true, result };
    } catch (error) {
      return { path, ok: false, error: error.message, envelope: error.envelope };
    }
  });
  const hasSchematic = files.some((file) => extname(file).toLowerCase() === '.esch2');
  const hasPcb = files.some((file) => extname(file).toLowerCase() === '.epcb2');
  // The .eprj3 manifest is JSON. format validate accepts DOCHEAD document streams.
  const manifest = { path: basename(project.manifest), format: project.metadata.format, ok: true };
  return { ok: hasSchematic && hasPcb && sources.every((entry) => entry.ok), manifest, hasSchematic, hasPcb, sources };
}

function saveBuildArtifacts(result) {
  writeJson(join(reportDir, 'build-result.json'), result);
  writeJson(join(reportDir, 'erc-report.json'), result.erc);
  writeFileSync(join(reportDir, 'schematic.pads.asc'), result.netlist, 'utf8');
  if (result.pcb.drc) writeJson(join(reportDir, 'pcb-drc-report.json'), result.pcb.drc);
  for (const [kind, exported] of Object.entries(result.exports)) {
    if (exported.error) {
      console.warn('Optional ' + kind + ' export: ' + exported.error);
      continue;
    }
    const data = Buffer.from(exported.base64, 'base64');
    const extension = extname(exported.name ?? '').toLowerCase();
    if (!['.csv', '.svg', '.png', '.zip', '.epro2'].includes(extension) || data.length !== exported.size) {
      throw new Error('Invalid ' + kind + ' export metadata or byte count');
    }
    writeFileSync(join(reportDir, kind + extension), data, { flag: 'wx' });
  }
}

function normalizePins(project, pageUuid) {
  const files = listSources(project.dir).filter((path) => extname(path) === '.esch2');
  const candidates = files.map((path) => ({ path, input: readFileSync(path, 'utf8') }))
    .filter(({ input }) => input.includes('"docType":"SCH_PAGE"') && input.includes('"uuid":"' + pageUuid + '"'));
  if (candidates.length !== 1) throw new Error('Cannot locate the unique placed schematic page');
  const [{ path, input }] = candidates;
  let symbol = false;
  let count = 0;
  const output = input.split('\n').map((line) => {
    const divider = line.indexOf('||');
    if (divider < 0) return line;
    const header = JSON.parse(line.slice(0, divider));
    if (header.type !== 'DOCHEAD' && (header.type !== 'PIN' || !symbol)) return line;
    const raw = line.slice(divider + 2).trimEnd();
    const trailer = raw.endsWith('|') ? '|' : '';
    const body = JSON.parse(trailer ? raw.slice(0, -1) : raw);
    if (header.type === 'DOCHEAD') {
      symbol = body.docType === 'SYMBOL';
      return line;
    }
    if (body.x % 10 === 0 && body.y % 10 === 0) return line;
    if (body.yAxisDirection !== 'up' || ![0, 90, 180, 270].includes(body.rotation)) {
      throw new Error('Unexpected pin geometry for ' + header.id);
    }
    const outward = (n) => Math.sign(n) * Math.ceil(Math.abs(n) / 10) * 10;
    const horizontal = body.rotation % 180 === 0;
    const x = horizontal ? outward(body.x) : Math.floor(body.x / 10) * 10;
    const y = horizontal ? Math.floor(body.y / 10) * 10 : outward(body.y);
    const extension = (x - body.x) * (body.rotation === 0 ? -1 : body.rotation === 180 ? 1 : 0) +
      (y - body.y) * (body.rotation === 90 ? -1 : body.rotation === 270 ? 1 : 0);
    count++;
    return line.slice(0, divider + 2) + JSON.stringify({ ...body, x, y, length: body.length + extension }) + trailer;
  }).join('\n');
  if (count) {
    writeFileSync(join(reportDir, 'before-pin-alignment.esch2.bak'), input, { flag: 'wx' });
    const temporary = path + '.f555.tmp';
    writeFileSync(temporary, output, { flag: 'wx' });
    callCli(['format', 'validate', '--file', cliPath(temporary), '--fail-on-problem']);
    renameSync(temporary, path);
  }
  writeJson(join(reportDir, 'pin-alignment.json'), { path: cliPath(relative(project.dir, path)), count, grid: 10 });
}

function closeOwnedSession(id) {
  callCli(['session', 'close', '--session', id, '--destroy']);
  const session = callCli(['session', 'list']).find((entry) => entry.sessionId === id);
  if (session?.origin === 'cli' && session.status === 'closed') {
    callCli(['session', 'abort', '--session', id]);
  }
}

function checkSchematicGeometry(directory, build) {
  const { blocks, sheet, flags } = build.graphics ?? {};
  if (blocks?.length !== 4 || !sheet || flags < 4) throw new Error('Missing measured schematic geometry');
  const inside = ([l, b, r, t], x, y, m = 0) => x >= l + m && x <= r - m && y >= b + m && y <= t - m;
  for (const [l, b, r, t] of blocks) {
    const [tl, tb, tr, tt] = sheet.titleBlock;
    if (!inside(sheet.inner, l, b, sheet.margin) || !inside(sheet.inner, r, t, sheet.margin) ||
        !(r < tl || l > tr || b > tt || t < tb)) throw new Error('Module encroaches on the A4 margin or title block');
  }
  const assertPoint = (x, y, name) => {
    if (![x, y].every((n) => Number.isFinite(n) && n % 10 === 0) ||
        !blocks.some((block) => inside(block, x, y, 4))) throw new Error('Invalid grid or position: ' + name + ' at ' + x + ',' + y);
  };
  const componentIds = new Set(build.components.map(({ primitiveId }) => primitiveId));
  for (const component of build.components) {
    for (const pin of component.pins) assertPoint(pin.x, pin.y, component.designator + '.' + pin.pinNumber);
  }
  let pageCount = 0;
  let wires = 0;
  let anchors = 0;
  let power = 0;
  let rectangles = 0;
  const titles = new Set();
  for (const file of listSources(directory).filter((path) => extname(path) === '.esch2')) {
    let targetPage = false;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const divider = line.indexOf('||');
      if (divider < 0) continue;
      const { type, id } = JSON.parse(line.slice(0, divider));
      const raw = line.slice(divider + 2).trimEnd().replace(/\|$/, '');
      if (!raw) continue;
      if (type === 'DOCHEAD') {
        const { uuid, docType } = JSON.parse(raw);
        targetPage = uuid === build.pageUuid && docType === 'SCH_PAGE';
        if (targetPage) pageCount++;
      }
      if (!targetPage) continue;
      if (type === 'LINE') {
        const { startX, startY, endX, endY } = JSON.parse(raw);
        assertPoint(startX, startY, id);
        assertPoint(endX, endY, id);
        if ((startX === endX) === (startY === endY)) throw new Error('Non-orthogonal or empty wire: ' + id);
        wires++;
      } else if (type === 'ATTR') {
        const { x, y, key, value } = JSON.parse(raw);
        // A canvas WIRE has an empty, non-label NET slot when its name is supplied by a power flag.
        if ((key === 'NET' || key === '_NETLABEL_') && value) assertPoint(x, y, id);
      } else if (type === 'COMPONENT') {
        const { x, y } = JSON.parse(raw);
        // The supplied A4 border/title symbol is anchored at the page origin.
        if (x === 0 && y === 0 && !componentIds.has(id)) continue;
        assertPoint(x, y, id);
        if (componentIds.has(id)) anchors++;
        else power++;
      } else if (type === 'RECT') {
        const { dotX1, dotY1, dotX2, dotY2 } = JSON.parse(raw);
        if (blocks.some(([l, b, r, t]) => Math.min(dotX1, dotX2) === l &&
          Math.min(dotY1, dotY2) === b && Math.max(dotX1, dotX2) === r && Math.max(dotY1, dotY2) === t)) rectangles++;
      } else if (type === 'TEXT') {
        const { x, y, value, text } = JSON.parse(raw);
        const title = value ?? text;
        if (blocks.some((block) => block[4] === title)) {
          assertPoint(x, y, id);
          titles.add(title);
        }
      }
    }
  }
  if (pageCount !== 1 || anchors !== componentIds.size || power !== flags || !wires ||
      rectangles !== 4 || titles.size !== 4) throw new Error('Incomplete persisted module geometry: ' +
        JSON.stringify({ pageCount, anchors, power, wires, rectangles, titles: titles.size }));
  return { anchors, power, wires, rectangles, titles: [...titles], grid: 10 };
}

function publish(project, build) {
  const target = join(fixture, projectSlug);
  const staging = join(reportDir, 'project-staging');
  listSources(project.dir);
  if (existsSync(target) || existsSync(staging)) throw new Error('Fixture target or staging already exists');
  cpSync(project.dir, staging, { recursive: true, errorOnExist: true, force: false });
  for (const file of listSources(staging).filter((file) => extname(file) === '.epcb2')) {
    const input = readFileSync(file, 'utf8');
    let config = '';
    let display;
    const output = input.split('\n').map((line) => {
      if (!line.includes('||') || !line.endsWith('|')) return line;
      const divider = line.indexOf('||');
      const header = JSON.parse(line.slice(0, divider));
      if (header.type === 'DOCHEAD') { config = ''; display = undefined; }
      if (!['PREFERENCE', 'PRIMITIVE'].includes(header.type)) return line;
      const body = JSON.parse(line.slice(divider + 2, -1));
      if (header.type === 'PREFERENCE' && typeof body.preferenceConfig === 'string') config = body.preferenceConfig;
      if (header.id === JSON.stringify(['PRIMITIVE', 'ALL', 0])) display = body.display;
      if (header.type === 'PREFERENCE' && !Object.hasOwn(body, 'preferenceConfig')) {
        body.preferenceConfig = config;
      } else if (header.type === 'PRIMITIVE' && !Object.hasOwn(body, 'display') && Object.hasOwn(body, 'color') &&
          ['DRC', 'PROHIBITEDREGION', 'BOARDSHAPE', 'PARTITION'].some((kind) =>
            header.id === JSON.stringify(['PRIMITIVE', kind, 0])) && typeof display === 'boolean') {
        body.display = display;
      } else return line;
      return line.slice(0, divider + 2) + JSON.stringify(body) + '|';
    }).join('\n');
    if (output !== input) writeFileSync(file, output, 'utf8');
  }
  const validation = validateProject({ ...project, dir: staging });
  writeJson(join(reportDir, 'format-validation.json'), validation);
  const ercErrors = build.erc.filter((issue) => issue?.type !== 'warn').length;
  const outside = build.erc.filter(({ rule }) => rule === 'OBJECTOUTSIDESHEET').length;
  const offGrid = build.erc.filter(({ rule }) => rule === 'NETOBJECTONGRID').length;
  const overlapOk = build.overlaps?.pageUuid === build.pageUuid &&
    build.overlaps.checkedCount === build.componentCount && build.overlaps.overlaps?.length === 0 &&
    build.overlaps.uncheckedComponents?.length === 0;
  const visualOk = ['schematic.png', 'svg.svg'].every((name) => existsSync(join(reportDir, name)));
  if (ercErrors || outside || offGrid || !overlapOk || !visualOk || build.checkedPads !== 80 ||
      build.connectivityProblems.length || build.pcb.error || !validation.ok) {
    throw new Error('Fixture acceptance failed. ERC errors=' + ercErrors +
      ', outside=' + outside + ', off-grid=' + offGrid + ', overlap check=' + overlapOk +
      ', visuals=' + visualOk + ', pads=' + build.checkedPads +
      ', net mismatches=' + build.connectivityProblems.length + ', PCB import=' +
      (build.pcb.error ?? 'ok') + ', source format=' + (validation.ok ? 'ok' : 'failed'));
  }
  writeJson(join(reportDir, 'geometry-validation.json'), checkSchematicGeometry(staging, build));
  renameSync(staging, target);
  console.log('Fixture project: ' + cliPath(join(target, basename(project.manifest))));
  console.log('ERC, format validation and PCB DRC reports: ' + cliPath(reportDir));
  console.log('PCB synchronization completed. DRC entries on the unrouted PCB: ' + build.pcb.drc.length);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
    throw new Error('Usage: node run-host.mjs [--dry-run]');
  }
  const dryRun = args[0] === '--dry-run';
  const doctor = callCli(['doctor']);
  if (doctor?.connected !== true || doctor.versionMatch !== true) {
    throw new Error('EDA bridge unavailable or version mismatch: ' + JSON.stringify(doctor));
  }
  const mode = callCli(['mode', 'query']);
  if (mode?.mode !== 'HALF_OFFLINE') {
    throw new Error('F-555 needs HALF_OFFLINE for online parts and local eprj3 persistence. Current mode: ' + mode?.mode);
  }
  if (resume) {
    const root = 'C:/Users/Dell-PC/Documents/LCEDA-Pro/projects';
    const dir = join(root, projectSlug);
    if (lstatSync(dir).isSymbolicLink()) throw new Error('Invalid resume project directory');
    const manifest = join(dir, projectSlug + '.eprj3');
    const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
    const build = JSON.parse(readFileSync(join(reportDir, 'build-result.json'), 'utf8'));
    if (metadata.format !== 'folder' || metadata.content !== 'OmniLab-EDA F-555 ' + projectSlug ||
        build.projectSlug !== projectSlug || !build.projectId) throw new Error('Resume run identity mismatch');
    publish({ dir, manifest, metadata }, build);
    return;
  }
  mkdirSync(reportDir, { recursive: true });

  let cliSessionId;
  let sessionClosed = false;
  let projectRoots;
  let previousDirs;
  let description;
  let creating = false;
  let build;
  try {
    let invocationError;
    try {
      const opened = callCli(['open', '--headless', 'true']);
      if (typeof opened?.sessionId !== 'string' || !opened.sessionId) throw new Error('open did not return a sessionId');
      cliSessionId = opened.sessionId;
      const parts = invoke(cliSessionId, 'step1-lookup-parts.js');
      if (!parts || Array.isArray(parts) || typeof parts !== 'object' || !Object.keys(parts).length) {
        throw new Error('Library lookup returned an invalid parts map');
      }
      writeJson(join(artifacts, 'parts-resolved.json'), parts);
      writeJson(join(reportDir, 'parts-resolved.json'), parts);
      const buildArgs = { projectName, projectSlug, parts };
      const plan = invoke(cliSessionId, 'step2-build-schematic.js', { ...buildArgs, dryRun: true });
      if (plan?.projectSlug !== projectSlug || !Array.isArray(plan.projectRoots) ||
          !plan.projectRoots.length || typeof plan.description !== 'string') {
        throw new Error('Missing eprj3 project roots or run identity in the build plan');
      }
      if (!plan.projectRoots.every((root) => typeof root === 'string' && isAbsolute(root))) {
        throw new Error('The client returned an invalid local project root');
      }
      description = plan.description;
      writeJson(join(reportDir, 'build-plan.json'), plan);
      if (!dryRun) {
        const defaultRoot = plan.projectRoots[0];
        const authorizedRoot = 'C:/Users/Dell-PC/Documents/LCEDA-Pro/projects';
        const isAuthorized = (path) => cliPath(path).replace(/\/$/, '').toLowerCase() === authorizedRoot.toLowerCase();
        if (!(withinFixture(defaultRoot) || isAuthorized(defaultRoot)) ||
            !(withinFixture(realpathSync(defaultRoot)) || isAuthorized(realpathSync(defaultRoot)))) {
          throw new Error('Default EDA project root is outside the authorized scope: ' + defaultRoot);
        }
        projectRoots = [realpathSync(defaultRoot)];
        previousDirs = new Set(childProjectDirs(projectRoots).map((dir) => dir.toLowerCase()));
        creating = true;
        const placedPage = invoke(cliSessionId, 'step2-build-schematic.js', { ...buildArgs, defaultRoot }, 480000);
        if (!placedPage?.page?.uuid || !placedPage.components?.length) throw new Error('Invalid component placement result');
        writeJson(join(reportDir, 'placement.json'), placedPage);
        const placedProject = findOwnedProject(projectRoots, previousDirs, description);
        if (!placedProject) throw new Error('Cannot locate the newly placed project');
        normalizePins(placedProject, placedPage.page.uuid);
        build = invoke(cliSessionId, 'step2-build-schematic.js', { ...buildArgs, defaultRoot, placedPage }, 480000);
        if (build?.projectSlug !== projectSlug || !build.projectId || !Array.isArray(build.erc) ||
            !Array.isArray(build.connectivityProblems) || typeof build.netlist !== 'string' ||
            !build.pcb || !build.exports) {
          throw new Error('Invalid schematic build result');
        }
        saveBuildArtifacts(build);
      }
    } catch (error) {
      invocationError = error;
      throw error;
    } finally {
      if (cliSessionId) {
        try {
          closeOwnedSession(cliSessionId);
          sessionClosed = true;
        } catch (error) {
          if (!invocationError) throw error;
          console.error('Session cleanup also failed: ' + error.message);
        }
      }
    }

    if (dryRun) {
      console.log('Read-only EDA plan saved in ' + cliPath(reportDir));
      return;
    }

    const project = findOwnedProject(projectRoots, previousDirs, description);
    if (!project) throw new Error('The new eprj3 project was not found under the configured EDA project roots');
    publish(project, build);
  } catch (error) {
    if (creating && sessionClosed) {
      try {
        const project = findOwnedProject(projectRoots, previousDirs, description);
        if (project) {
          const rollbackDir = join(dirname(project.dir), '.omnilab-f555-rollback');
          mkdirSync(rollbackDir, { recursive: true });
          if (!lstatSync(rollbackDir).isDirectory() || lstatSync(rollbackDir).isSymbolicLink()) {
            throw new Error('Invalid rollback directory: ' + rollbackDir);
          }
          renameSync(project.dir, join(rollbackDir, projectSlug));
          console.error('Rolled back the new local project into ' + cliPath(join(rollbackDir, projectSlug)));
        }
      } catch (rollbackError) {
        console.error('New project rollback failed: ' + rollbackError.message);
      }
    }
    if (existsSync(reportDir)) console.error('Run reports: ' + cliPath(reportDir));
    throw error;
  }
}

try {
  main();
} catch (error) {
  console.error('[F-555] ' + error.message);
  process.exitCode = 1;
}

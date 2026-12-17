const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { log } = require('../src/utils/logger');
const { downloadImageBuffer, computeImageHash } = require('../src/utils/imageDownloader');
const { computePerceptualHash } = require('../src/utils/perceptualHash');
const { archiveScamImage } = require('../src/utils/imageArchive');
const { isKnownScamImageHash, findSimilarScamImage, addScamImage } = require('../src/services/scamDatabase');

const MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const SIGNED_LINK_PARAMS = ['ex', 'is', 'hm'];

const isHttpUrl = (source) => /^https?:\/\//i.test(source);

const clean = (value) =>
  value
    .trim()
    .replace(/^[\s'"<]+/, '')
    .replace(/[\s'">]+$/, '');

let prompter = null;

const ask = (question) => {
  if (!prompter) prompter = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    prompter.question(question, (answer) => resolve(clean(answer)));
    prompter.once('close', () => resolve(''));
  });
};

const closePrompter = () => {
  if (prompter) prompter.close();
};

// The shell splits an unquoted link on '&', so 'ex' survives and the signature does not.
const hasLostItsSignature = (source) => {
  let url;
  try {
    url = new URL(source);
  } catch {
    return false;
  }

  if (!/(^|\.)discord(app)?\.(com|net)$/i.test(url.hostname)) return false;

  const present = SIGNED_LINK_PARAMS.filter((param) => url.searchParams.has(param));
  return present.length > 0 && present.length < SIGNED_LINK_PARAMS.length;
};

const resolveSource = async (source) => {
  if (!hasLostItsSignature(source)) return source;

  log.warn('This Discord link lost part of its signature to the shell, which splits it on "&", and would come back as a 404.');
  return ask('Paste the full link here (the shell will not touch it), or press Enter to skip: ');
};

const readSource = async (source) => {
  if (isHttpUrl(source)) {
    const downloaded = await downloadImageBuffer(source);
    if (!downloaded) return null;
    return { buffer: downloaded.buffer, mimeType: downloaded.mimeType, url: source };
  }

  const filePath = path.resolve(source);
  if (!fs.existsSync(filePath)) {
    log.warn(`File not found: ${filePath}`);
    return null;
  }

  const extension = path.extname(filePath).toLowerCase();
  const mimeType = MIME_BY_EXTENSION[extension];
  if (!mimeType) {
    log.warn(`Unsupported image extension '${extension}': ${filePath}`);
    return null;
  }

  return { buffer: fs.readFileSync(filePath), mimeType, url: `manual://${path.basename(filePath)}` };
};

// Same path the detector takes after a positive verdict, minus the AI call.
const addSource = async (source) => {
  const target = await resolveSource(source);
  if (!target) {
    log.warn(`Skipped: ${source}`);
    return false;
  }

  const image = await readSource(target);
  if (!image) {
    log.warn(`Skipped: ${target}`);
    return false;
  }

  const hash = computeImageHash(image.buffer);
  if (isKnownScamImageHash(hash)) {
    log.info(`Already in the database, nothing to do: ${hash}`);
    return false;
  }

  const phash = await computePerceptualHash(image.buffer);
  const similar = findSimilarScamImage(phash);

  addScamImage(hash, image.url, phash);
  archiveScamImage(image.buffer, hash, image.mimeType);

  log.info(`Added ${hash} (phash ${phash}, ${(image.buffer.length / 1_000_000).toFixed(2)} MB) from ${image.url}`);
  if (similar) {
    log.info(`Note: already visually similar to ${similar.hash}, so the bot was likely catching this one by pHash.`);
  }
  return true;
};

const joinSplitPath = (sources) => {
  if (sources.length < 2 || sources.some(isHttpUrl)) return sources;

  const joined = sources.join(' ');
  const everyPieceExists = sources.every((source) => fs.existsSync(path.resolve(source)));
  if (everyPieceExists || !fs.existsSync(path.resolve(joined))) return sources;

  log.info(`Treating the arguments as one path with spaces: ${joined}`);
  return [joined];
};

const askForSources = async () => {
  log.info('Paste one image link or file path per line. Press Enter on an empty line to start.');
  const sources = [];
  for (;;) {
    const answer = await ask(sources.length === 0 ? 'Image: ' : 'Another one (Enter to finish): ');
    if (!answer) return sources;
    sources.push(answer);
  }
};

const main = async () => {
  let sources = joinSplitPath(process.argv.slice(2).map(clean).filter(Boolean));

  if (sources.length === 0) sources = await askForSources();

  if (sources.length === 0) {
    log.info('Nothing to add. Run "npm run scam" with no arguments to paste links, or pass them as quoted arguments.');
    return;
  }

  let added = 0;
  for (const source of sources) {
    added += (await addSource(source)) ? 1 : 0;
  }

  log.info(`Done: ${added} of ${sources.length} image(s) added to the database and archived in learned-images/.`);
  if (added === 0) process.exitCode = 1;
};

main()
  .catch((err) => {
    log.error(`Failed to add scam image: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(closePrompter);

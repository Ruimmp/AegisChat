const fs = require('fs');
const path = require('path');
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

const isHttpUrl = (source) => /^https?:\/\//i.test(source);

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
  const image = await readSource(source);
  if (!image) {
    log.warn(`Skipped: ${source}`);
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

const main = async () => {
  const sources = process.argv.slice(2);

  if (sources.length === 0) {
    log.info('Usage: npm run scam -- <image-url-or-file> [more...]');
    log.info('Accepts Discord CDN links (they expire about 24h after being issued) and local image files.');
    return;
  }

  let added = 0;
  for (const source of sources) {
    added += (await addSource(source)) ? 1 : 0;
  }

  log.info(`Done: ${added} of ${sources.length} image(s) added to the database and archived in learned-images/.`);
  if (added === 0) process.exitCode = 1;
};

main().catch((err) => {
  log.error(`Failed to add scam image: ${err.message}`);
  process.exit(1);
});

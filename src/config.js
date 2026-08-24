'use strict';

const os = require('node:os');
const path = require('node:path');

function getCandidateDirectory(env = process.env) {
  return env.AUTOLOG_CANDIDATE_DIR || path.join(
    os.homedir(),
    '.cyberboss',
    'autolog-handoff',
    'candidates',
    'v1',
  );
}

module.exports = { getCandidateDirectory };

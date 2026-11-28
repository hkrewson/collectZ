'use strict';

const express = require('express');
const { getRequestOrigin } = require('../services/requestOrigin');
const { buildCoreInstanceContract } = require('../services/coreInstance');
const { buildBrowserCompanionRelease } = require('../services/browserCompanionRelease');

const router = express.Router();

router.get('/core/instance', (req, res) => {
  res.json(buildCoreInstanceContract({ origin: getRequestOrigin(req) }));
});

router.get('/browser-companion/release', (_req, res) => {
  res.json(buildBrowserCompanionRelease());
});

module.exports = router;

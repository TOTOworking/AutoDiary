'use strict';

const crypto = require('node:crypto');

class FakeDtpProvider {
  constructor(proposal, options = {}) {
    this.provider = options.provider || 'fake';
    this.model = options.model || 'fake-v1';
    this.config_fingerprint = options.config_fingerprint || crypto.createHash('sha256').update('fake').digest('hex');
    this.proposal = proposal;
    this.request_id = options.request_id ?? 'req_test';
    this.error = options.error;
    this.call_count = 0;
    this.requests = [];
  }

  async generateStructured(request) {
    this.call_count += 1;
    this.requests.push(request);
    if (this.error) throw this.error;
    return { proposal: this.proposal, request_id: this.request_id };
  }
}

module.exports = { FakeDtpProvider };

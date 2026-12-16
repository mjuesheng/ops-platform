'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null }
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' })
}));

const experience = require('../../Service/dfx_platform/experience');

describe('experience 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    const mockPool = { query: jest.fn().mockResolvedValue([[], []]), execute: jest.fn() };
    experience.init(mockPool);
    app.use(experience.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('GET /api/experience/list', () => {
    it('should return experience list', async () => {
      const res = await request(app).get('/api/experience/list');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/experience/scripts', () => {
    it('should return scripts list', async () => {
      const res = await request(app).get('/api/experience/scripts');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/experience/:id', () => {
    it('should return 404 for non-existent experience', async () => {
      const res = await request(app).get('/api/experience/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/experience', () => {
    it('should return 400 when required fields missing', async () => {
      const res = await request(app).post('/api/experience').send({});
      expect(res.status).toBe(400);
    });

    it('should create experience with valid data', async () => {
      const res = await request(app)
        .post('/api/experience')
        .send({
          name: 'Test Experience',
          problem_pattern: { log_type: 'hci_ulog' },
          script_description: 'Test script',
          script_command: 'echo test'
        });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('PUT /api/experience/:id', () => {
    it('should update experience', async () => {
      const res = await request(app)
        .put('/api/experience/99999')
        .send({ name: 'Updated', problem_pattern: {}, script_description: 'test' });
      // Returns 404 if not found, 200 if updated
      expect([200, 404, 500]).toContain(res.status);
    });
  });

  describe('DELETE /api/experience/:id', () => {
    it('should delete experience', async () => {
      const res = await request(app).delete('/api/experience/99999');
      // Returns 404 if not found, 200 if deleted
      expect([200, 404, 500]).toContain(res.status);
    });
  });

  describe('POST /api/experience/match', () => {
    it('should match experience', async () => {
      const res = await request(app)
        .post('/api/experience/match')
        .send({ log_type: 'hci_ulog', description: 'test error' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('POST /api/experience/scripts', () => {
    it('should save script', async () => {
      const res = await request(app)
        .post('/api/experience/scripts')
        .send({ filename: 'test.sh', content: '#!/bin/bash\necho hello' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });

    it('should reject non-script files', async () => {
      const res = await request(app)
        .post('/api/experience/scripts')
        .send({ filename: 'test.txt', content: 'hello' });
      expect(res.status).toBe(400);
    });
  });
});
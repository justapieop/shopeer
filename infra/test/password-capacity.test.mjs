import "reflect-metadata";
import assert from "node:assert/strict";
import { it } from "node:test";
import { ConfigService } from "@nestjs/config";
import { ResilienceModule } from "@nestjs/resilience";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AuthController } from "../dist/nest/modules/auth/Auth.controller.js";
import { AuthService } from "../dist/nest/modules/auth/Auth.service.js";

it("shares password capacity across login and registration and releases it after failed logins", { timeout: 10000 }, async () => {
  const full = Promise.withResolvers();
  const release = Promise.withResolvers();
  let logins = 0;
  let registrations = 0;
  const module = await Test.createTestingModule({
    imports: [ResilienceModule.forRoot()],
    controllers: [AuthController],
    providers: [
      { provide: ConfigService, useValue: new ConfigService() },
      { provide: AuthService, useValue: {
        async login() {
          if (++logins === 4) full.resolve();
          await release.promise;
          return null;
        },
        async registration() {
          registrations++;
          return { id: "1", username: "buyer", suspended: false };
        },
      } },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  await app.init();
  const http = request(app.getHttpServer());
  const active = Promise.all(Array.from({ length: 4 }, () =>
    http.post("/auth/login").send({ username: "buyer", password: "password" }).expect(400).then(() => {}),
  ));
  try {
    await full.promise;
    const response = await http.post("/auth/register").send({}).expect(503);
    assert.equal(response.body.code, "BULKHEAD_FULL");
    assert.equal(registrations, 0);
    release.resolve();
    await active;
    await http.post("/auth/register").send({}).expect(201);
    assert.equal(registrations, 1);
  } finally {
    release.resolve();
    await active.finally(() => app.close());
  }
});

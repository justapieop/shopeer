import type { MigrationInterface, QueryRunner } from "typeorm";

export class CheckoutReceipts1794300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE checkout_receipts (
      user_id text NOT NULL,
      request_key varchar(255) NOT NULL,
      order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      receipt jsonb NOT NULL,
      PRIMARY KEY (user_id, request_key)
    )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DROP TABLE checkout_receipts");
  }
}

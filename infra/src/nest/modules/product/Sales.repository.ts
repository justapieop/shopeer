import { ConflictError, InvalidParametersError, NotFoundError } from "@shopeer/domain";
import { paginationOffset, type Pagination, type SalesPeriod, type SalesRepository, type SellerProduct } from "@shopeer/case";
import { Column, Entity, PrimaryColumn, type EntityManager } from "typeorm";
import { requireTransaction } from "../../../database/requireTransaction.js";
import { ProductEntity } from "./Product.repository.js";

@Entity({ name: "sales_periods" })
export class SalesPeriodEntity implements SalesPeriod {
  @PrimaryColumn({ type: "text" }) id!: string;
  @Column({ type: "text", name: "product_id" }) productId!: string;
  @Column({ type: "integer" }) quantity!: number;
  @Column({ type: "integer" }) remaining!: number;
  @Column({ type: "integer", name: "additional_stock" }) additionalStock!: number;
  @Column({ type: "timestamptz", name: "starts_at" }) startsAt!: Date;
  @Column({ type: "timestamptz", name: "ends_at" }) endsAt!: Date;
}

export class TypeOrmSalesRepository implements SalesRepository {
  constructor(private readonly manager: EntityManager, private readonly onSaved: () => void) {}

  async publish(sellerId: string, productId: string, id: string, additionalStock: number, endsAt: Date): Promise<SalesPeriod> {
    requireTransaction(this.manager);
    const product = await this.manager.getRepository(ProductEntity).createQueryBuilder("product")
      .where("product.id = :productId AND product.sellerId = :sellerId", { productId, sellerId })
      .setLock("pessimistic_write").getOne();
    if (!product) throw new NotFoundError("Product not found");
    // Read the clock after the lock: a checkout or another publication may have made us wait.
    const [{ now }] = await this.manager.query(`SELECT clock_timestamp() AS now`);
    if (product.saleEndsAt && product.saleEndsAt > now && product.stock > 0) throw new ConflictError("The current sales period has not ended");
    if (endsAt <= now) throw new InvalidParametersError("End date must be in the future");
    const quantity = product.stock + additionalStock;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2_147_483_647) throw new InvalidParametersError("Total quantity must be between 1 and 2147483647");
    const period = { id, productId, quantity, remaining: quantity, additionalStock, startsAt: now as Date, endsAt };
    await this.manager.insert(SalesPeriodEntity, period);
    await this.manager.update(ProductEntity, { id: productId }, { stock: quantity, saleId: id, saleEndsAt: endsAt });
    this.onSaved();
    return period;
  }

  async list(sellerId: string, pagination: Pagination): Promise<SellerProduct[]> {
    const products = await this.manager.find(ProductEntity, {
      select: { id: true, name: true, price: true, stock: true },
      where: { sellerId }, order: { name: "ASC", id: "ASC" },
      skip: paginationOffset(pagination), take: pagination.limit,
    });
    if (!products.length) return [];

    const page = new Map<string, SellerProduct>();
    for (const { id, name, price, stock } of products) {
      page.set(id, { productId: id, name, price, stock, periods: [] });
    }
    // Limit each indexed product history before combining the results.
    const periods = await this.manager.query<SalesPeriod[]>(`
      SELECT p.id, p.product_id AS "productId", p.quantity, p.remaining,
             p.additional_stock AS "additionalStock", p.starts_at AS "startsAt", p.ends_at AS "endsAt"
      FROM unnest($1::text[]) AS requested(id)
      CROSS JOIN LATERAL (
        SELECT id, product_id, quantity, remaining, additional_stock, starts_at, ends_at
        FROM sales_periods WHERE product_id = requested.id
        ORDER BY starts_at DESC, id DESC LIMIT 20
      ) AS p
      ORDER BY p.product_id, p.starts_at DESC, p.id DESC
    `, [[...page.keys()]]);
    for (const period of periods) page.get(period.productId)!.periods.push(period);
    return [...page.values()];
  }
}

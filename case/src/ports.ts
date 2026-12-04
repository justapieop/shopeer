import type { Pagination } from "./pagination.js";
import type {
  Cart,
  CartItem,
  Category,
  Order,
  Product,
  Role,
  User,
  Transaction,
} from "@shopeer/domain";

export interface CartRepository {
  /** Lock the parent cart until transaction end, before reading or changing lines. */
  lockCart(cartId: string): void | Promise<void>;
  save(cart: Cart): Cart | Promise<Cart>;
  fetchCartById(cartId: string): Cart | null | Promise<Cart | null>;
  fetchCartByUserId(userId: string): Cart | null | Promise<Cart | null>;
  /**
   * Stores `cart` unless its user already owns a cart, and returns the user's
   * cart either way. Must be atomic: two concurrent calls for the same user
   * end up with a single cart (each user has at most one cart).
   */
  insertIfAbsent(cart: Cart): Cart | Promise<Cart>;
}

export interface CartItemRepository {
  save(cartItem: CartItem): CartItem | Promise<CartItem>;
  /** Update an existing line only; return false if it was removed or replaced. */
  updateQuantity(cartItem: CartItem): boolean | Promise<boolean>;
  fetchCartItemByItemId(
    itemId: string,
  ): CartItem | null | Promise<CartItem | null>;
  fetchCartItem(
    cartId: string,
    productId: string,
  ): CartItem | null | Promise<CartItem | null>;
  fetchCartItemsByCartId(cartId: string): CartItem[] | Promise<CartItem[]>;
  fetchCartItemsByProductId(
    productId: string,
  ): CartItem[] | Promise<CartItem[]>;
  /**
   * Adds `cartItem` to its cart. If the cart already has a line for the same
   * product, increases that line's quantity by `cartItem.quantity` instead.
   * Must be atomic so that two quick "add to cart" clicks never create two
   * lines for one product. Returns the resulting line.
   */
  addOrIncreaseQuantity(cartItem: CartItem): CartItem | Promise<CartItem>;
  /** Returns false when the cart has no line for this product. */
  deleteCartItem(cartId: string, productId: string): boolean | Promise<boolean>;
  deleteCartItemsByCartId(cartId: string): void | Promise<void>;
}

export interface CategoryRepository {
  save(category: Category): Category | Promise<Category>;
  fetchCategoryById(
    categoryId: string,
  ): Category | null | Promise<Category | null>;
  fetchAllCategories(): Category[] | Promise<Category[]>;
}

export interface OrderRepository {
  fetchCheckoutReceipt(userId: string, key: string): Order | null | Promise<Order | null>;
  saveCheckoutReceipt(key: string, order: Order): void | Promise<void>;
  fetchHandlerOrders(pagination: Pagination, status?: Order["status"]): Order[] | Promise<Order[]>;
  /** Atomic compare-and-set inside UnitOfWork.execute; stale requests cannot overwrite a later state. */
  transitionStatus(orderId: string, from: Order["status"], to: Order["status"]): boolean | Promise<boolean>;
  fetchOrdersBySellerId(sellerId: string, pagination: Pagination): Order[] | Promise<Order[]>;
  fetchOrderBySellerId(sellerId: string, orderId: string): Order | null | Promise<Order | null>;
  /**
   * Persists a new order created from the cart `cartId` inside UnitOfWork.execute:
   *
   * 1. Checks that the cart still holds the ordered products and
   *    quantities, otherwise throws `CartChangedError`.
   * 2. Takes each item's quantity out of its product's stock. Must be safe
   *    against concurrent checkouts: stock never goes below zero and one unit
   *    is never sold twice. If any product lacks stock, throws
   *    `OutOfStockError` listing every such product.
   * 3. Saves the order with its items.
   * 4. Removes the ordered lines from the cart.
   *
   * Caller must lock the parent cart before reading its lines. Requires a
   * transaction-scoped repository. Let errors escape the callback
   * so the Unit of Work rolls back all changes, including earlier operations.
   */
  placeOrder(order: Order, cartId: string): void | Promise<void>;
  fetchOrderById(orderId: string): Order | null | Promise<Order | null>;
  fetchOrdersByUserId(userId: string, pagination: Pagination): Order[] | Promise<Order[]>;
}

/** Repositories share one transaction and must only be used within its callback. */
export interface RepositorySet {
  readonly carts: CartRepository;
  readonly cartItems: CartItemRepository;
  readonly products: ProductRepository;
  readonly orders: OrderRepository;
  readonly users: UserRepository;
  readonly categories: CategoryRepository;
  readonly roles: RoleRepository;
}

export interface UnitOfWork<TRepositories = RepositorySet> {
  /** Commits on success; rolls back and rethrows on failure. Resolves after commit. */
  execute<T>(work: (repositories: TRepositories) => Promise<T>): Promise<T>;
}

export interface ProductRepository {
  assignSeller(productId: string, sellerId: string): boolean | Promise<boolean>;
  save(product: Product): Product | Promise<Product>;
  fetchProductById(productId: string): Product | null | Promise<Product | null>;
  fetchProductsByIds(productIds: string[]): Product[] | Promise<Product[]>;
  fetchAllProducts(pagination: Pagination): Product[] | Promise<Product[]>;
  fetchProductsByCategory(categoryId: string, pagination: Pagination): Product[] | Promise<Product[]>;
}

export interface RoleRepository {
  save(role: Role): Role | Promise<Role>;
  fetchRoleById(roleId: string): Role | null | Promise<Role | null>;
  /** The role the user belongs to. Each user has exactly one role. */
  fetchRoleByUserId(userId: string): Role | null | Promise<Role | null>;
}

export interface UserRepository {
  /** Insert only; duplicate usernames raise UsernameAlreadyExistsError. */
  create(user: User): User | Promise<User>;
  save(user: User): User | Promise<User>;
  fetchUserById(id: string): User | null | Promise<User | null>;
  fetchUserByUsername(username: string): User | null | Promise<User | null>;
}

/**
 * Creates unique ids for new domain objects.
 * Use cases depend on this port instead of a concrete library, so the
 * infrastructure layer decides how ids look and tests can use predictable ids.
 */
export interface IdGenerator {
  generate(): string;
}

export interface TransactionRepository {
  save(transaction: Transaction): Transaction | Promise<Transaction>;
  fetchTransactionsByOrderId(
    orderId: string,
  ): Transaction[] | Promise<Transaction[]>;
  fetchTransactionById(
    transactionId: string,
  ): Transaction | null | Promise<Transaction | null>;
}

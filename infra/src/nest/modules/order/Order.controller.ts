import { BadRequestException, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { PaginationQueryDto } from "../../common/Pagination.dto.js";
import { OrderUseCase } from "@shopeer/case";
import { Permission, type Order } from "@shopeer/domain";
import type { User as DomainUser } from "@shopeer/domain";
import { User as AuthenticatedUser } from "../../common/decorators/User.decorator.js";
import { OrderResponseDto } from "./Order.dto.js";
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import { ApiErrors } from "../../common/openapi/ApiErrors.js";
import { RequirePermissions } from "../../common/decorators/RequirePermissions.decorator.js";

@RequirePermissions(Permission.Buy)
@Controller()
@ApiTags("Orders")
@ApiCookieAuth("cookie")
@ApiErrors(
  { status: 401, description: "Missing, invalid, or expired JWT, or the token's user no longer exists." },
  { status: 403, description: "The authenticated user is suspended or lacks the Buy permission." },
  { status: 500, description: "An unexpected server error occurred." },
)
export class OrderController {
  public constructor(
    @Inject(OrderUseCase)
    private readonly orderUseCase: OrderUseCase,
  ) { }

  @Post("/orders/:orderId/confirm-receipt")
  @HttpCode(200)
  @ApiOperation({ summary: "Confirm receipt of your order", description: "Only the buyer can confirm receipt, after a handler confirms delivery. Completes the order. Repeated confirmation is safe." })
  @ApiParam({ name: "orderId", type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  @ApiErrors({ status: 404, description: "Order does not exist or belongs to another buyer." }, { status: 409, description: "Delivery has not been confirmed or the order was cancelled." })
  public async confirmReceipt(@AuthenticatedUser() user: DomainUser, @Param("orderId") orderId: string): Promise<OrderResponseDto> {
    return OrderResponseDto.from(await this.orderUseCase.confirmReceipt(user.id, orderId));
  }

  /** Turns the current user's cart into an order. 201 Created on success. */
  @Post("/checkout")
  @ApiHeader({ name: "Idempotency-Key", required: false, description: "Use a fresh key per purchase and reuse it on retries. Scoped to the buyer. Successful retries return the original receipt." })
  @ApiOperation({ summary: "Check out the current user's cart", description: "Atomically reserves stock, creates the order with price snapshots, and removes purchased cart lines. No request body is needed." })
  @ApiCreatedResponse({ type: OrderResponseDto, headers: { "Idempotent-Replayed": { description: "True when returning a previous checkout receipt.", schema: { type: "string" } } } })
  @ApiErrors(
    { status: 400, description: "Invalid idempotency key." },
    { status: 404, description: "A cart product is no longer available." },
    { status: 409, description: "The cart is empty, changed during checkout, or has insufficient stock. Stock conflicts include productIds." },
  )
  public async checkout(@AuthenticatedUser() user: DomainUser, @Headers("idempotency-key") key: string | undefined,
    @Res({ passthrough: true }) response: Response): Promise<OrderResponseDto> {
    if (key === undefined) return OrderResponseDto.from(await this.orderUseCase.checkout(user.id));
    if (!/^[\x20-\x7e]{1,255}$/.test(key)) throw new BadRequestException("Invalid idempotency key");
    const result = await this.orderUseCase.checkoutWithKey(user.id, key);
    if (result.replayed) response.setHeader("Idempotent-Replayed", "true");
    return OrderResponseDto.from(result.order);
  }

  @Get("/orders")
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "List the current user's orders", description: "Returns a page of orders sorted newest first, then by ID descending. Defaults to page 1 with 20 results; maximum limit is 100." })
  @ApiOkResponse({ type: [OrderResponseDto] })
  @ApiErrors({ status: 400, description: "Invalid pagination parameters." })
  public async listOrders(@AuthenticatedUser() user: DomainUser, @Query() pagination: PaginationQueryDto): Promise<OrderResponseDto[]> {
    const orders: Order[] = await this.orderUseCase.listOrders(user.id, pagination);
    return orders.map(OrderResponseDto.from);
  }

  @Get("/orders/:orderId")
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "Get one of the current user's orders" })
  @ApiParam({ name: "orderId", type: String, example: "order-1" })
  @ApiOkResponse({ type: OrderResponseDto })
  @ApiErrors({ status: 404, description: "The order does not exist or belongs to another user." })
  public async getOrder(@AuthenticatedUser() user: DomainUser, @Param("orderId") orderId: string): Promise<OrderResponseDto> {
    return OrderResponseDto.from(await this.orderUseCase.getOrder(user.id, orderId));
  }
}

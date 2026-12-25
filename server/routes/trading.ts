// Paper & live trading REST routes (order placement, history, positions,
// square-off and paper sync). Route groups live in ./trading/*.
import express from "express";
import { registerOrderRoutes } from "./trading/order";
import { registerTradeHistoryRoutes } from "./trading/history";
import { registerOrdersRoutes } from "./trading/orders";
import { registerPositionsRoutes } from "./trading/positions";
import { registerSquareOffRoutes } from "./trading/squareOff";
import { registerPaperSyncRoutes } from "./trading/paperSync";

export function registerTradingRoutes(app: express.Application) {
  registerOrderRoutes(app);
  registerTradeHistoryRoutes(app);
  registerOrdersRoutes(app);
  registerPositionsRoutes(app);
  registerSquareOffRoutes(app);
  registerPaperSyncRoutes(app);
}

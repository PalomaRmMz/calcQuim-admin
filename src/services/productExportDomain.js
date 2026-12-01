import { productActivity } from "../domain/activityScope.mjs";
import { normalizeText } from "../utils/catalogUtils.js";

export const productModule = product => product.inventorySupplyId != null ? "supply" : productActivity(product);
export const classifiedBy = product => productModule(product) === "JARCERIA" ? "hardwareCategoryId" : "categoryId";
export const isGlove = product => productModule(product) === "JARCERIA" && /^guantes?\b/.test(normalizeText(product.name));


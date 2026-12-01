import { productActivity } from "../domain/activityScope.mjs";
import { isGloveName } from "../domain/hardwareCreation.mjs";

export const productModule = product => product.inventorySupplyId != null ? "supply" : productActivity(product);
export const classifiedBy = product => productModule(product) === "JARCERIA" ? "hardwareCategoryId" : "categoryId";
export const isGlove = product => productModule(product) === "JARCERIA" && isGloveName(product.name);


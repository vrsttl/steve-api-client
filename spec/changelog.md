# Changelog bb-fulfillment-api v2

Any notable future changes for users & contract tests for this API are documented in this file.   
*The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Calendar Versioning](https://calver.org/).*

The published date in this changelog corresponds to the completion date of the development work. In most cases, however, the change was taken online a few days later.



## [v2.2026-12-16.stable]

### Changed

- The maximum length of `productTitle` on `POST /product-draft` is now 230 characters (previously 255). The contents
  (e.g. `, 75 ml`) are appended to the title when the product is created from the draft, and the result must not
  exceed 255 characters. Longer titles are rejected with HTTP 400 and the error code `DATA_INVALID`.

## [v2.2026-11-26.stable]

### Added

- The `deliveryShipment` resource now contains `deliveredAt`, the date and time at which the carrier reported the
  shipment as delivered.
- New query params `filter[shipmentDeliveredDateFrom]` and `filter[shipmentDeliveredDateTo]` to the `GET /delivery`
  collection endpoint.

## [v2.2026-11-19.stable]

### Changed

- API status changed from beta to stable.

## [v2.2026-10-12.beta]

### Changed

- `POST /shop` now stores `meta.printOrderDocument` as `false` when it is omitted or `null`, so new shops
  default to not printing a delivery slip (Lieferschein). Existing shops keep their current setting.

## [v2.2026-10-06.beta]

### Added

- HTTP 503 response status with error code `SERVICE_NOT_AVAILABLE` and a `Retry-After` header.
  See API description for the recommended retry strategy.

## [v2.2026-09-29.beta]

### Added

- New reasons for inventory product journal entries (`GET /product/{productNumber}/journal` and `GET /product-journal`).

## [v2.2026-09-24.beta]

### Added

- New error code `ORDER_NOT_EDITABLE_WAREHOUSE_PROCESSING` for `PATCH /order/{orderNumber}`,
  returned when the warehouse has already started processing the order.
- The `order` resource now contains the boolean `editable`, indicating whether the order can currently be
  updated via `PATCH /order/{orderNumber}`.

## [v2.2026-09-17.beta]

### Added

- New endpoint `GET /product/{productNumber}/stock-check` to read the warehouse stock checks requested for a product.

### Changed

- The `stockCheck` resource now also contains `createdDate` and `completedAt`.

## [v2.2026-09-11.beta]

### Added

- New reason `inventory` for product journal entries (`GET /product/{productNumber}/journal` and
  `GET /product-journal`). Stock changes resulting from a completed inventory (stocktaking) are now
  reported with the reason `inventory` instead of `correction`. The reason can also be used in
  `filter[reason]`. Inventories which are not completed yet are still reported as `correction`.

## [v2.2026-09-09.beta]

### Added

- New endpoint `POST /product/{productNumber}/stock-check` to request a warehouse stock check for a product.

### Changed

- Tracking urls of an inbound delivery can only be added and removed while the inbound delivery is
  in status `open` or `in_progress`. For inbound deliveries in status `completed` or `deleted`,
  `POST /inbound-delivery/{inboundDeliveryNumber}/tracking-url` and
  `DELETE /inbound-delivery/{inboundDeliveryNumber}/tracking-url/{trackingUrlId}` are answered with
  `409 INBOUND_DELIVERY_NOT_EDITABLE`. Existing tracking urls remain readable in any status.

## [v2.2026-09-07.beta]

### Added

- New endpoints to manage the tracking urls of an inbound delivery:
    - `POST /inbound-delivery/{inboundDeliveryNumber}/tracking-url`
    - `DELETE /inbound-delivery/{inboundDeliveryNumber}/tracking-url/{trackingUrlId}`
- New field `trackingUrls` on the `inboundDelivery` resource (`GET /inbound-delivery` and
  `GET /inbound-delivery/{inboundDeliveryNumber}`) listing the tracking urls of an inbound delivery
  (`trackingUrlId`, `trackingUrl`). If the inbound delivery has no tracking urls, `null` is returned.

## [v2.2026-08-20.beta]

### Added

- New endpoint to cancel the unavailable order items of orders:
    - `POST /order/{orderNumber}/cancel-unavailable-order-items`

## [v2.2026-08-11.beta]

### Changed

- The maximum length of the fields `customer.deliveryAddress.city` and `customer.invoiceAddress.city` on the for order creation (`POST /order/{orderNumber}`) has been changed from 255 chars to 30 chars. 

## [v2.2026-08-07.beta]

### Added

- New optional field `desiredShippingDate` on the `order` resource.
- New endpoint `PATCH /order/{orderNumber}` to update orders.

## [v2.2026-08-03.beta]

### Added

- New endpoint `GET /packaging` to read the packaging materials available for a shop.
- New `packaging.materials` field on the shipments of the delivery resource (`GET /delivery` and
  `GET /delivery/{deliveryNumber}`) listing all packaging materials used for a shipment (`code`, `type`, `count`).

## [v2.2026-07-20.beta]

### Added

- New endpoint `GET /product-journal` to read the stock journal of a shop across all products of a shop.

## [v2.2026-07-10.beta]

### Changed

- The `active` field of the `shop` resource is now read-only and can no longer be set through the API; any `active` value submitted to `POST /shop` or `PATCH /shop` is ignored. `active` is still returned on the `shop` resource, and `GET /shop` still supports filtering via `filter[isActive]`.

### Removed

- The `active` field from the request body of `POST /shop` and `PATCH /shop`. It is therefore no longer required for `POST /shop`.

## [v2.2026-06-18.beta]

### Deprecated

- The `taxCode` field on the `productDraft` resource is obsolete. On `POST /product-draft` any submitted `taxCode` value is now ignored, the field is no longer required, and it is always returned as `null` in all product draft responses. A default tax rate is stored automatically in the background.

## [v2.2026-06-10.beta]

### Removed

- Removed the bulk import endpoints `POST /bulk-import/order`, `POST /bulk-import/inbound-delivery` and `POST /bulk-import/product-draft`.
- Removed the bulk import template download endpoints `GET /bulk-import/template/order`, `GET /bulk-import/template/inbound-delivery` and `GET /bulk-import/template/product-draft`.

## [v2.2026-06-08.beta]

### Added

- New `minAvailableStock` field on the `productDraft` resource.

## [v2.2026-06-01.beta]

### Added

- New `options.printOrderDocument` field for order creation (`POST /order/{orderNumber}`) to control whether a delivery slip (Lieferschein) is printed and included with the shipment. When omitted, it falls back to the shop's `meta.printOrderDocument` and then defaults to `true`. For deliveries into customs-required countries a delivery slip is always included regardless of this flag.
- New `meta.printOrderDocument` field on the `shop` resource as the shop-level default for `options.printOrderDocument`.

## [v2.2026-05-06.beta]

### Added

- New field `externalListings` to the `product` resource.

## [v2.2026-04-30.beta]

### Added

- New error code `ORDER_UNKNOWN_VAT_FOR_COUNTRY` to `POST /order/{orderNumber}`, returned with `422 Unprocessable Entity` when a `vat` value on an order item or delivery cost does not match any known tax rate for the delivery country.

## [v2.2026-04-21.beta]

### Added

- New `PATCH /product/{productNumber}` endpoint to update an existing product.
- New `minAvailableStock` field on the `product` resource, returned by `GET /product/{productNumber}` and `GET /product`.

## [v2.2026-04-08.beta]

### Added

- New `PATCH /inbound-delivery/{inboundDeliveryNumber}` endpoint to update an existing inbound delivery.
  Only inbound deliveries where booking-in has not yet started can be edited.
  Supports updating `expectedDeliveryDate`, `inboundDeliveryName`, `inboundDeliveryNote`, and `products`.
  Products can be added, updated (change `announcedCount`), or removed (set `announcedCount` to 0).

## [v2.2026-03-12.beta]

### Added

- New `GET /disco-shop` endpoint to return a paginated collection of shops from DISCO.

## [v2.2026-02-03.beta]

### Added

- New `meta.deliverySlipNotes` field to the `shop` resource as a default for order delivery slip notes.

### Changed

- `deliverySlipNotes` for order creation now falls back to `shop.meta.deliverySlipNotes` when omitted.
- Increased max length of `orderNotes` and `deliverySlipNotes` to 1024.

## [v2.2026-01-16.beta]

### Added

- New error code `SHOP_NOT_ACTIVE` to the `POST /inbound-delivery/{inboundDeliveryNumber}`, `POST /product-draft` and `POST /order/{orderNumber}/reconsign` endpoints.

## [v2.2025-11-10.beta]

### Changed

- Maximum amount of product numbers allowed in the `filter[productNumber]` query parameter of the `GET /product`
  endpoint limited to 100.

## [v2.2025-10-23.beta]

### Added

- New sortable field `createDate` to the `GET /inbound-delivery` endpoint.

### Changed

- Default sort order for `GET /inbound-delivery` endpoint to `createDate` in descending order.

## [v2.2025-08-18.beta]

### Added

- New field `articleItemStatus` to the `product` resource.

## [v2.2025-08-01.beta]

### Added

- `GET /delivery-expense` endpoint.

## [v2.2025-05-14.beta]

### Removed

- `filter[meta][shopifyDefaultShop]` and `filter[meta][shopifyOrderCountryCode]` from `GET /shop` endpoint.
- The fields `meta.shopifyMultiShop`, `meta.shopifyDefaultShop` and `meta.shopifyOrderCountryCode` from the `shop` resource.

## [v2.2025-05-13.beta]

### Changed

- Handling of `locked` values for `stocked`, `available` and `incoming` of the `product` and `stock` resources.

## [v2.2025-04-17.beta]

### Added

- New field `priceType` to the `product` resource.

## [v2.2025-04-03.beta]

### Added

- New fields `dimensions.weight`, `dimensions.height`, and `dimensions.depth` to the `product` resource.

## [v2.2025-03-25.beta]

### Removed

- The `amazonOrderId` field in the order resource.

## [v2.2025-03-24.beta]

### Added

- Add `amazonSellerOrderId`, `amazonVendorOrderId` and `amazonFbaShipmentId` to the order resource.

### Changed

- The `amazonOrderId` field in the order resource is now the `amazonSellerOrderId` field.

### Deprecated

- The `amazonOrderId` field in the order resource. Will be removed in the next release.

## [v2.2025-03-19.beta]

### Added

- New field `productOptions` to the `product` resource.

## [v2.2025-02-17.beta]

### Added

- Validation for fields `dimensions.weight`, `dimensions.height`, and `dimensions.depth` of the `product-draft`
  resource to ensure that the values are greater than 0.

## [v2.2025-02-11.beta]

### Changed

- Made fields `ean`, `dimensions.weight`, `dimensions.height`, and `dimensions.depth` required for the `product-draft`
  resource.

## [v2.2025-02-04.beta]

### Added

- Support for `externalOrderId`, `customer.deliveryAddress.nameLine1` and `customer.deliveryAddress.nameLine2` to
  the `filter[search]` query parameter of the `GET /order` collection endpoint.

## [v2.2025-01-31.beta]

### Added

- New query param `filter[hasProductImage]` to the `GET /product` collection endpoint.
- New field `image` to the `product` resource.

## [v2.2025-01-24.beta]

### Added

- New optional fields `ean`, `dimensions.weight`, `dimensions.height`, and `dimensions.depth` to the `product-draft`
  resource.

## [v2.2024-10-18.beta]

### Added

- New query param `filter[orderNumber]` to the `GET /order` collection endpoint.

## [v2.2024-10-04.beta]

### Changed

- Made field `streetNumber` optional for `customer.invoiceAddress` and `customer.deliveryAddress` in the `order` resource.

### Removed

- Field `streetNumberRequired` from the `country` resource.
- Error codes `ORDER_STREET_NUMBER_REQUIRED_FOR_COUNTRY_MISSING_IN_DELIVERY_ADDRESS` and
  `ORDER_STREET_NUMBER_REQUIRED_FOR_COUNTRY_MISSING_IN_INVOICE_ADDRESS` from the `POST /order/{orderNumber}` endpoint.

## [v2.2024-09-23.beta]

### Added

- New query param `filter[allShipmentsHaveExternalShipmentIds]` to the `GET /delivery` collection endpoint.

### Changed

- Made query param `filter[orderNumber]` optional for the `GET /delivery` collection endpoint.

## [v2.2024-09-16.beta]

### Removed

- Error code `SHIPMENT_WITH_STEVE_EXTERNAL_SHIPMENT_ID_ALREADY_EXISTS` and `409 Conflict` error response from the
  `PATCH /delivery/{deliveryNumber}/shipment/{shipmentNumber}` endpoint.

## [v2.2024-09-02.beta]

### Added

- New query params `filter[reconsignmentWasPreAnnounced]` and `filter[search]` to the `GET /reconsignment` collection endpoint.

## [v2.2024-08-27.beta]

### Added

- New field `streetNumberRequired` to the `country` resource.
- New error codes `ORDER_STREET_NUMBER_REQUIRED_FOR_COUNTRY_MISSING_IN_DELIVERY_ADDRESS`,
  `ORDER_STREET_NUMBER_REQUIRED_FOR_COUNTRY_MISSING_IN_INVOICE_ADDRESS`, and
  `ORDER_PHONE_REQUIRED_FOR_COUNTRY_MISSING` to the `POST /order/{orderNumber}` endpoint.

## [v2.2024-08-13.beta]

### Fixed

- Fixed `count`, `availableCount`, and `price.value` for `order.orderItems.*` with `bundledProducts`.

## [v2.2024-07-23.beta]

### Added

- `GET /product/{productNumber}/stock-reference` endpoint.

## [v2.2024-07-18.beta]

### Added

- New query param `filter[productType]` to the `GET /product` collection endpoint.
- New field `bundledProducts` to the product resource.
- New field `meta.orderNotesPrecedingText` to the `shop` resource. This optional definable text is added to the
  beginning of the `orderNotes` of every order created for the shop.

### Changed

- Reduced maximum length of the `orderNotes` fields in the `order` resource to fit preceding text.

## [v2.2024-07-04.beta]

### Added

- New field `partialDeliveryPending` to the `order` resource.

## [v2.2024-07-03.beta]

### Added

- New field `lockReason` to the `order` resource.

## [v2.2024-06-27.beta]

### Added

- New field `productDraftDate` to the `product-draft` resource.
- New query parameter `filter[productDraftDateFrom]`to the `GET /product-draft` endpoint.
- New query parameter `filter[productDraftDateTo]`to the `GET /product-draft` endpoint.
- New query parameter `sortBy`to the `GET /product-draft` endpoint.

## [v2.2024-05-13.beta]

### Added

- `POST /order/{orderNumber}/partial-delivery` endpoint.
- New field `deliveredPartially` to the `order.delivery` resource.

## [v2.2024-04-29.beta]

### Added

- New error code `ORDER_OUTDATED_VAT_FOR_COUNTRY` to `POST /order/{orderNumber}`.

## [v2.2024-04-25.beta]

### Added

- New field `reservedFor.shopify` to the product resource.

## [v2.2024-04-24.beta]

### Added

- New endpoint to cancel open order items of orders:
    - `POST /order/{orderNumber}/cancel-open-order-items`
- New field `orderItemsCancelable` to the `order` resource.

## [v2.2024-04-23.beta]

### Added

- New `shipments.*.journal.*.typeCode` "fulfillment_packed" to the delivery resource.

## [v2.2024-04-22.beta]

### Added

- New sortable field `locked` to product and stock resources.

## [v2.2024-04-09.beta]

### Added

- New field `reservedFor` to the `stock` resource.
- New field `productTitle` to the `inventory-movement` resource.

## [v2.2024-04-08.beta]

### Added

- New message code `ORDER_NUMBER_HAS_SPACES_AT_START_OR_END` to `POST /order/{orderNumber}`.
- New message code `INBOUND_DELIVERY_NUMBER_HAS_SPACES_AT_START_OR_END` to `POST /inbound-delivery/{inboundDeliveryNumber}`.
- New message code `PRODUCT_NUMBER_HAS_SPACES_AT_START_OR_END` to `POST /product-draft`.
- New fields `stocked`, `reserved`, `available`, and `incoming` to the `product` resource.
- New query params `sortBy`, `filter[productNumber]`, and `filter[productAvailabilityStatus]` to the `GET /product` collection endpoint.
- New query param `filter[search]` to the `GET /report/inventory-movements` collection endpoint.

### Changed

- `POST /order/{orderNumber}` does not allow spaces at the start or end of `orderNumber`.
- `POST /inbound-delivery/{inboundDeliveryNumber}` does not allow spaces at the start or end of `inboundDeliveryNumber`.
- `POST /product-draft` does not allow spaces at the start or end of `productNumber`.
- Deliveries are now already returned with the status "delivered" when packed and not when transferred to the delivery agent.

## [v2.2024-04-02.beta]

### Added

- New query parameter `filter[projectId]` to the `GET /shop` collection endpoint.

## [v2.2024-03-22.beta]

### Added

- New field `orderItems.availableCount` to the `order` resource.
- New query parameter `filter[deliverabilityStatus]`to the `GET /order` endpoint.

## [v2.2024-02-26.beta]

### Removed

- Error code `ORDER_NOT_RECONSIGNABLE`.

### Added

- The `proviceCode` of `customer.invoiceAddress` and `customer.deliveryAddress` is automatically detected if not
  provided for addresses in Italy when using the `POST /order/{orderNumber}` endpoint.

## [v2.2024-02-13.beta]

### Added

- New query parameters `filter[reconsignmentAnnouncementDateFrom]` and `filter[reconsignmentAnnouncementDateTo]` and
  `filter[search]` to the `GET /reconsignment-announcement` endpoint.
- New field `externalOrderReference` to the `reconsignmentAnnouncement` resource.

## [v2.2024-02-12.beta]

### Added

- `orderItems.*.canceledCount`, `orderItems.*.deliveredCount`, and `orderItems.*.returnedCount` to the `order` resource.

### Changed

- Canceled and returned `orderItems` are now included in the `order` resource.

## [v2.2024-02-09.beta]

### Added

- New `status` "redacted" to the order resource.
- New error codes `ORDER_NOT_RECONSIGNABLE_DUE_TO_GDPR_REDACTION` and `ORDER_NOT_RECONSIGNABLE_DUE_TO_DELIVERY_STATUS`.

## [v2.2024-02-06.beta]

### Changed

- The shipping label for reconsignment announcements where `reconsignmentAnnouncementCompleted` is true can not be
  downloaded with the `GET /reconsignment-announcement/{reconsignmentAnnouncementNumber}/document/{documentCode}`
  endpoint anymore

## [v2.2024-01-30.beta]

### Added

- New field `movementEntries.*.reference.companyCode` to the `inventoryMovement` resource. Only shown if external company, default null

## [v2.2024-01-26.beta]

### Added

- New property `supplierPurchasePriceEUR` to `productDraft` resource

### Removed

- Property `suggestedRetailPriceEUR` from `productDraft` resource

## [v2.2024-01-18.beta]

### Added

- `GET /bulk-import/template/order` and `POST /bulk-import/order` endpoints to allow bulk import of orders.

### Changed

- The content of the `error.references.fieldReference` in the `error` resource has been moved to the `key` field because the previous key did not provide any additional value.

### Removed

- The field `error.references.fieldReference` in the `error` resource.

## [v2.2024-01-16.beta]

### Added

- New endpoints to create and read reconsignment announcements:
  - `POST /order/{orderNumber}/reconsign`
  - `GET /reconsignment-announcement`
  - `GET /reconsignment-announcement/{reconsignmentAnnouncementNumber}`
  - `GET /reconsignment-announcement/{reconsignmentAnnouncementNumber}/document/{documentType}`
- New field `brandNumber` to the `product` resource.
- New field `email` to `PATCH /shop` endpoint.

### Changed

- Renamed `meta.shopifyOverwriteCustomerEmailEnabled` to `meta.overwriteCustomerEmailEnabled` in the `shop` resource to make clear that this is not limited to shopify customers.


## [v2.2023-11-30.beta]

### Added

- New fields `packaging.height`, `packaging.width`, and `packaging.depth` to `deliveryShipment` resource

## [v2.2023-11-28.beta]

### Fixed

- The `GET /product-unit` endpoint now only returns valid unit codes.

### Changed

- The values for `contentsUnit` of the `product` and `product-draft` resources have changed and can be queried via the
  `GET /product-unit` endpoint.
- The `POST /product-draft` endpoint now only accepts a selection of valid codes for `contentsUnit`.
- The values for `taxCode` of the `product` resource have changed to match the `product-draft` resource.

## [v2.2023-11-06.beta]

### Added

- `GET /bulk-import/template/product-draft` and `POST /bulk-import/product-draft` endpoints
- `batches` to the `delivery` resource

## [v2.2023-10-25.beta]

### Added

- `sortBy` query parameter to `GET /stock` collection endpoint.

## [v2.2023-10-24.beta]

### Changed

- `productNumber`, `inboundDeliveryNumber` maximal length was shortened from 250 to 248 characters for internal reasons

### Added

- Added `GET /product-draft`, `GET /product-draft/{productDraftId}`, `POST /product-draft`, `DELETE /product-draft/{productDraftId}`

## [v2.2023-10-16.beta]

### Removed

- `POST /product` endpoint. Products need to go through a compliance process which can not be done via this endpoint.
  (Note that this is a breaking change, but the endpoint was unused and the change therefore considered valid.)

## [v2.2023-10-02.beta]

### Added

- error when attempting to ship to a pickup station of a carrier which needs the customer email address, but no customer email address is provided
- `traceCodes` to `deliveryShipmentLine` Resource, to allow the traceability of the products in the delivery

## [v2.2023-09-25.beta]

### Added

- New properties `stockSubtractedExternal` and `stockReturnedExternal` to `report/inventory-movements` resource to be able to distinguish between internal and external sales and reconsignments

## [v2.2023-09-08.beta]

### Added

- New properties `reconsignmentCountryCode` and `reconsignmentDeliveryServiceCode` to `Reconsignment` resource

## [v2.2023-09-06.beta]

### Added

- New property `projectId` to `Shop` resource

## [v2.2023-08-29.beta]

### Added

- New property `productNumberManufacturer` to `Product` resource

### Changed

- Improved documentation of endpoints which manipulate resources - e.g. simplified descriptions or added more
  information like the maximal length of a property

## [v2.2023-08-14.beta]

### Added

- New property `orderDeliveryServiceCode` to `Reconsignment` resource when retrieving data. This value represent the
  delivery service code used to create the order

- New property `reconsignmentDeliveryServiceCode` to `Reconsignment` resource when retrieving data. This value represent
  the delivery service code used for the reconsignment

- New property `customsClearanceRequired` to `Country` resource when retrieving data, which indicate that customs
  clearance is necessary

## [v2.2023-08-02.beta]

### Added

- new `GET /delivery/{deliveryNumber}/document/{documentCode}` endpoint

## [v2.2023-08-01.beta]

### Added

- new `POST /report/inventory-movements` endpoint

## [v2.2023-07-31.beta]

### Added

- new `POST /product/{productNumber}/stock/add` endpoint in non production environments to enable testing with increased
  stock

## [v2.2023-07-27.beta]

### Added

- New property `inboundDeliveryNote` to `inbound-delivery` resource when retrieving data

## [v2.2023-07-25.beta]

### Added

- New property `references` to errors containing a list of references to the fields causing the error where applicable.
- New and more descriptive error codes.

## [v2.2023-07-06.beta]

### Added

- new `filter[search]` for the `GET /order` collection endpoint

## [v2.2023-06-23.beta]

### Added

- new `bundle` `source` to the `product` Resource, to improve communication for products that are composed of individual
  positions and therefore not necessarily from the same source

## [v2.2023-06-19.beta]

### Changed

- The `GET /bulk-import/template/inbound-delivery` endpoint is now secured with OAuth in order to be able to provide
  individual fill-in help

## [v2.2023-06-19.beta]

### Fixed

- The enums `productType`, `articleVariantType`, and `variantGroup` of the `product` resource are extended by missing
  values

## [v2.2023-06-14.beta]

### Changed

- The file type for the `GET /bulk-import/template/inbound-delivery` endpoint is now controlled by the accept header,
  therefore the `route.format` parameter was removed.
- The file type for the `POST /bulk-import/inbound-delivery` endpoint is now controlled by the content type header of
  the `multipart/formdata` file, therefore the `route.format` parameter was removed.

## [v2.2023-06-02.beta]

### Changed

- The `search` filter in the `GET /product` endpoint now supports `ean`

### Added

- `createDate` to `inbound-delivery` resource
- `filter[createDateFrom]` and `filter[createDateTo]` to `GET /inbound-delivery` endpoint

## [v2.2023-05-24.beta]

### Added

- New field `source` for the `product` resource

## [v2.2023-05-23.beta]

### Added

- New field `currencyCode` to the country resource returned by the `GET /country` collection endpoint to indicate which
  currency should be used for orders to the country.
- Validation for the `currencyCode` field in both the `orderItems` and `deliveryCosts` sections of the
  `POST /order/{orderNumber}` endpoint.

## [v2.2023-05-19.beta]

### Added

- Added `defaultCurrency` to `shop` resource

## [v2.2023-05-15.beta]

### Added

- New paginationMode `totalCount` for all paginated endpoints to return the total amount of items in collections.

## [v2.2023-05-09.beta]

### Added

- Add `sortBy` query parameter to `GET /inbound-delivery` collection endpoint.
- Add `sortBy` query parameter to `GET /order` collection endpoint.

## [v2.2023-05-08.beta]

### Added

- Add `filter[search]` query parameter to `GET /inbound-delivery` collection endpoint.
- Add `filter[expectedDeliveryDateFrom]` query parameter to `GET /inbound-delivery` collection endpoint.
- Add `filter[expectedDeliveryDateTo]` query parameter to `GET /inbound-delivery` collection endpoint.

## [v2.2023-05-03.beta]

### Changed

- `deliveryCosts` of `order` resource to array.

### Added

- `deliveryCosts.title` to `order` resource.

## [v2.2023-05-02.beta]

### Fixed

- Documentation of `order.status` is extended by missing value "canceled".

## [v2.2023-04-29.beta]

### Added

- GET `/inbound-delivery/{inboundDeliveryNumber}/document/{documentCode}` endpoint

## [v2.2023-04-26.beta]

### Changed

- It is no longer possible to create an order or inboundDelivery with a reference number that starts with the prefix
  reserved for internal references.

## [v2.2023-04-12.beta]

### Added

- A more detailed description that the field `value` of the price schema used in the order resource refers to a single
  unit price value and is not the total aggregated price value.

## [v2.2023-04-06.beta]

### Added

- `cancelable` flag to `order` resource
- `reference` to `product`/`journal` resource

## [v2.2023-04-05.beta]

### Added

- `journal` to `delivery`/`shipment` resource

## [v2.2023-03-31.beta]

### Fixed

- Define nullable fields of the product resource returned by `GET /product` and `GET /product/{productNumber}` as
  nullable.

## [v2.2023-03-28.beta]

### Added

- Add `filter[externalOrderReference]` query parameter to `GET /order` collection endpoint.
- Add `filter[orderDateFrom]` query parameter to `GET /order` collection endpoint.
- Add `filter[orderDateTo]` query parameter to `GET /order` collection endpoint.

## [v2.2023-03-27.beta]

### Fixed

- `GET /product` and `GET /product/{productNumber}` now return bundle products. Note: The `supplierNumber` field was
  made nullable, since bundle products cannot be assigned to a supplier.

## [v2.2023-03-22.beta]

### Changed

- The `body.customer.firstname`, `body.customer.lastname`, `body.customer.invoiceAddress` fields of orderItems
  for `POST /order/{orderNumber}` are required if one of them is set, or if
  `meta.invoiceEnabled` of the associated shop is set to true

## [v2.2023-03-22.beta]

### Fixed

- Field `customer.invoiceAddress.street` is correctly transmitted via `POST /order/{orderNumber}`.

## [v2.2023-03-17.beta]

### Added

- Add `deliveryCosts` to order resource, which is required for `POST /order/{orderNumber}` if customs clearance is
  necessary for the delivery address of the order.

### Changed

- The `price` field of orderItems is now required for `POST /order/{orderNumber}` if customs clearance is necessary for
  the delivery address of the order.

### Changed

- The `amazonOrderId` field of orderItems is not required anymore, but optional for `POST /order/{orderNumber}` if
  `meta.invoiceEnabled` of the associated shop is set to true

## [v2.2023-03-10.beta]

### Added

- CRUD endpoints for the `role` and the `permission-role` resource
- GET collection endpoint for the `permission` resource

## [v2.2023-03-09.beta]

### Added

- `amazonOrderId` field to order resource.

## [v2.2023-03-03.beta]

### Changed

- Orders and inbound deliveries created manually by niceshops are now accessible via the API and prefixed with 'NICE'.

## [v2.2023-03-01.beta]

### Removed

- `filter[meta][shopifyOrderTags]` from `GET /shop` endpoint.

### Added

- `filter[meta][shopifyOrderCountryCode]` to `GET /shop` endpoint.

## [v2.2023-02-28.beta]

### Fixed

- `GET /inbound-delivery` collection endpoint to exclude entities where the DISCO reference cannot be converted from the
  collection.

## [v2.2023-02-24.beta]

### Added

- Support for shops that use the pools DISCO API, where a shop configuration value determines which DISCO API is used.
- `meta.invoiceEnabled` field to shops (returned from the `GET /shop` endpoint) that controls whether the fields
  `customer.firstname`, `customer.title`, `customer.company`, `customer.companyVatNumber`, `customer.lastname`,
  and `customer.invoiceAddress` of order endpoints are enabled or not.
- `shopCode` query parameter to `GET /product-unit` and `GET /country` endpoints.

## [v2.2023-02-23.beta]

### Added

- `filter[shopCode]` query parameter to `GET /shop` endpoint.
- `source` and `sourceLink` fields to order resource.

## [v2.2023-02-22.beta]

### Added

- `filter[reason]` to `GET /product/{productNumber}/journal` endpoint.

## [v2.2023-02-16.beta]

### Added

- `countryProvinces` field to country resource.

### Fixed

- OpenAPI documentation of field `provinceCode` of `POST /order/{orderNumber}` endpoint.

## [v2.2023-02-10.beta]

### Added

- `filter[meta][shopifyDefaultShop]` and `filter[meta][shopifyOrderTags]` query parameters to `GET /shop` endpoint.

## [v2.2023-02-07.beta]

### Changed

- Only products which are whitelisted for the given shopCode (not possible via the API) can be used in
  `POST /order/{orderNumber}`, `GET /product/{productNumber}`, `GET /product`, `GET /product/{productNumber}/journal`,
  `GET /stock` endpoints. Warning: This also means that any products created via `POST /product/{productNumber}` can not
  be accessed before the whitelist also contains the new product!
- `POST /product/{productNumber}` endpoint response changed from posted resources to information message, which informs
  the user why his products might be not immediately available for the API.

## [v2.2023-02-06.beta]

### Fixed

- `filter[productNumber]` query parameter of `GET /stock` endpoint to allow multiple values.

## [v2.2023-02-03.beta]

### Added

- `GET /bulk-import/template/inbound-delivery.{format}` collection endpoint.
- `POST /bulk-import/inbound-delivery.{format}` collection endpoint.

## [v2.2023-01-12.beta]

### Added

- `GET /product-unit` collection endpoint.

## [v2.2023-01-06.beta]

### Added

- `incoming` field to stock resource.
- `overbookingPossibilityStatus` field to stock resource.

### Changed

- The calculation of stock resource field `available` includes the amount in ongoing inbound deliveries if
  `overbookingPossibilityStatus` equals `only_inbound_deliveries`.

## [v2.2023-01-03.beta]

### Fixed

- OpenAPI documentation of order resource field `languageCode`.

## [v2.2023-01-02.beta]

### Fixed

- OpenAPI documentation of product resource field `productStatus`.

## [v2.2022-12-07.beta]

### Added

- `filter[search]` query parameter to `GET /product` collection endpoint.
- `deliverySlipNumber` field to inbound delivery resource.

## [v2.2022-12-06.beta]

### Added

- `GET /product/{productNumber}/journal` endpoint.

## [v2.2022-12-02.beta]

### Changed

- Internal changes allow the delivery status to be set to `delivered` closer and therefore earlier to the actual date
  the delivery was transferred to the delivery agent.

### Fixed

- The OpenAPI documentation correctly reflects the fact that only deliveries with status `delivered` are returned.

## [v2.2022-11-23.beta]

### Added

- `inboundDeliveryName` field to inbound delivery resource.
- Documentation that numbers of canceled resources cannot be reused.

## [v2.2022-11-09.beta]

### Added

- `externalOrderReference` field to order resource.

## [v2.2022-10-20.beta]

### Added

- `deliverySlipNotes` field to order resource.
- `customer.externalCustomerId` field to order resource.
- `orderItems.*.externalProductNumber` field to order resource.
- `filter[externalCustomerId]` query parameter to `GET /order` collection endpoint.

## [v2.2022-09-27.beta]

### Added

- `orderNotes` field to order resource.

## [v2.2022-09-22.beta]

### Added

- `PATCH /delivery/{deliveryNumber}/shipment/{shipmentNumber}` endpoint.

### Changed

- Renamed field of delivery resource to ensure clearer comprehensibility (`number`⟶`deliveryNumber`).
- Renamed field of shipment resource to ensure clearer comprehensibility (`number`⟶`shipmentNumber`).

## [v2.2022-09-15.beta]

### Changed

- When an order is redacted, the fields `customer.firstname`, `customer.lastname`, `customer.email`, `customer.phone`,
  `customer.invoiceAddress.street`, `customer.invoiceAddress.streetNumber`, `customer.deliveryAddress.nameLine1`,
  `customer.deliveryAddress.nameLine2`, `customer.deliveryAddress.street`, and `customer.deliveryAddress.streetNumber`
  are also redacted in the order resource.

## [v2.2022-09-11.beta]

### Added

- `POST /order/{orderNumber}/redact` endpoint.

## [v2.2022-09-09.beta]

### Added

- `externalOrderId` field to order resource.
- `filter[externalOrderId]` query parameter to `GET /order` collection endpoint.

## [v2.2022-08-16.beta]

### Changed

- Only regular orders are returned by endpoints `GET /order/{orderNumber}`, `GET /order` and
  `GET /report/clearing/orders`.

## [v2.2022-08-11.beta]

### Added

- `customer.phone` field to order resource.

### Changed

- Renamed fields of shop resource to ensure clearer comprehensibility (`discoShopCode`⟶`shopCode`,
  `discoReferencePrefix`⟶`internalReferencePrefix`).

## [v2.2022-07-29.beta]

### Added

- CHANGELOG.v2.md created to document any notable future changes for users & contract tests for this API.

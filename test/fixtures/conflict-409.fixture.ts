/**
 * Steve 409 bodies in the shapes seen in production and in the spec
 * (`errorResponse.errors[]`), keyed by scenario. Canonical code set:
 * ORDER_ALREADY_EXISTS, ORDER_ALREADY_CANCELED, ORDER_NOT_CANCELABLE,
 * ORDER_CANCELLATION_ALREADY_EXISTS, and for cancelInboundDelivery
 * INBOUND_DELIVERY_ALREADY_CANCELED, INBOUND_DELIVERY_NOT_CANCELABLE,
 * AMBIGUOUS_INBOUND_DELIVERY.
 */

export const cancelNotCancelableCode = { code: 'ORDER_NOT_CANCELABLE' }
export const cancelNotCancelableErrorCode = { errorCode: 'ORDER_NOT_CANCELABLE' }
export const cancelNotCancelableErrorsArray = {
  errors: [{ code: 'ORDER_NOT_CANCELABLE', message: 'The order can not be canceled', references: [] }],
}
export const cancelPendingCode = { code: 'ORDER_CANCELLATION_ALREADY_EXISTS' }
export const alreadyCanceledCode = { code: 'ORDER_ALREADY_CANCELED' }
export const alreadyCanceledErrorCode = { errorCode: 'ORDER_ALREADY_CANCELED' }
export const alreadyCanceledErrorsArray = {
  errors: [{ code: 'ORDER_ALREADY_CANCELED', message: 'The order is already canceled', references: [] }],
}
export const inboundAlreadyCanceledCode = { code: 'INBOUND_DELIVERY_ALREADY_CANCELED' }
export const inboundAlreadyCanceledErrorsArray = {
  errors: [{ code: 'INBOUND_DELIVERY_ALREADY_CANCELED', message: 'The inbound delivery is already canceled.', references: [] }],
}
export const inboundNotCancelableCode = { code: 'INBOUND_DELIVERY_NOT_CANCELABLE' }
export const inboundNotCancelableErrorsArray = {
  errors: [{ code: 'INBOUND_DELIVERY_NOT_CANCELABLE', message: 'The inbound delivery could not be canceled.', references: [] }],
}
export const inboundAmbiguousCode = { code: 'AMBIGUOUS_INBOUND_DELIVERY' }
export const inboundAmbiguousErrorsArray = {
  errors: [{ code: 'AMBIGUOUS_INBOUND_DELIVERY', message: 'Multiple inbound deliveries were found.', references: [] }],
}
/** Ambiguity wins: an "already canceled" for one of several deliveries proves nothing. */
export const inboundAmbiguousAndAlreadyCanceled = {
  errors: [{ code: 'INBOUND_DELIVERY_ALREADY_CANCELED' }, { code: 'AMBIGUOUS_INBOUND_DELIVERY' }],
}

export const unrecognisedCode = { code: 'SOMETHING_UNEXPECTED' }
export const emptyBody = {}

export const createAlreadyExistsCode = { code: 'ORDER_ALREADY_EXISTS' }
export const createAlreadyExistsError = { error: 'ORDER_ALREADY_EXISTS' }
export const createAlreadyExistsErrorsCode = { errors: [{ code: 'ORDER_ALREADY_EXISTS' }] }
export const createAlreadyExistsErrorsErrorCode = { errors: [{ errorCode: 'ORDER_ALREADY_EXISTS' }] }
export const createAlreadyExistsPlainText = 'Conflict: order_already_exists for STEVE-0001'
export const createNonMatchingErrors = {
  errors: [null, 'x', { code: 'PRODUCT_NOT_FOUND' }, { errorCode: 'OTHER' }],
}

/** A 4xx body that echoes a customer street, which must never reach a log line. */
export const STREET = 'Presernova cesta 5 Medvode'
export const streetBody = {
  errors: [{ code: 'INVALID_STREET', message: 'invalid street', value: STREET }],
}

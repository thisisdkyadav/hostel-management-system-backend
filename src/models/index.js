/**
 * Models Index
 * Central export point for all models
 */

// User Models
export * from './user/index.js'

// Hostel Models
export * from './hostel/index.js'

// Complaint Models
export * from './complaint/index.js'

// Visitor Models
export * from './visitor/index.js'

// Accommodation Models
export * from './accommodation/index.js'

// Event Models
export * from './event/index.js'

// Inventory Models
export * from './inventory/index.js'

// Attendance Models
export * from './attendance/index.js'

// Expenditure Models (Student Affairs)
export * from './expenditure/index.js'

// Student Affairs forms
export * from './form/index.js'

// Scanner Models (FaceScanner, ScannerAccount, ApiClient)
export * from './scanner/index.js'
export * from './iclock/index.js'

// Task Models
export * from './task/index.js'

// Notification Models
export * from './notification/index.js'

// Feedback Models
export * from './feedback/index.js'

// Certificate Models
export * from './certificate/index.js'

// Lost and Found Models
export * from './lost-found/index.js'

// Disciplinary Committee Models
export * from './disco/index.js'

// Insurance Models
export * from './insurance/index.js'

// Health Models
export * from './health/index.js'

// Configuration Models
export * from './config/index.js'

// Student Models
export * from './student/index.js'

// Award Models
export * from './award/index.js'

// Election Models
export * from './election/index.js'

// Club Models
export * from './club/index.js'

// Dining Models
export * from './dining/index.js'

// AuthZ audit models
export * from './authz/index.js'

// Action-link models
export { default as AccommodationBatch } from './accommodation/AccommodationBatch.model.js'
export { default as AccommodationReservation } from './accommodation/AccommodationReservation.model.js'
export { default as AccommodationNotification } from './accommodation/AccommodationNotification.model.js'
export { default as AccommodationDigest } from './accommodation/AccommodationDigest.model.js'
export * from './action-link/index.js'

// Generic audit-log models
export * from './audit/index.js'

// App usage (student devices / installed SMS app)
export * from './app-usage/index.js'

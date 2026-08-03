/**
 * 📤 Export Service
 * Generate CSV exports from query results, and push them to Google Sheets / Google Drive.
 */
import { batchWrite } from '../services/sheets.service.js';
import { uploadFile } from '../services/drive.service.js';

/**
 * Convert rows to CSV string
 * @param {Array<object>} rows — query result rows
 * @param {Array<string>} columns — columns to include (optional, defaults to all)
 * @returns {string} CSV content
 */
export function toCSV(rows, columns = null) {
  if (!rows || rows.length === 0) return '';

  const cols = columns || Object.keys(rows[0]);
  const header = cols.join(',');
  const lines = rows.map(row =>
    cols.map(col => {
      const val = row[col];
      if (val === null || val === undefined) return '';
      const str = String(val);
      // Escape quotes and wrap in quotes if needed
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return '"' + str.replace(/"/g, '""') + '"';
      }
      return str;
    }).join(',')
  );

  return header + '\n' + lines.join('\n');
}

/**
 * Send CSV as file download response
 */
export function sendCSV(res, rows, filename, columns = null) {
  const csv = toCSV(rows, columns);
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
  res.send(csv);
}

/**
 * Export rows to a Google Sheet tab (header row + data), replacing its contents.
 * @param {Array<object>} rows
 * @param {string} sheetName — tab name within the spreadsheet
 * @param {Array<string>} columns — optional column subset
 * @returns {Promise<object>} batchWrite result
 */
export async function exportToSheet(rows, sheetName, columns = null) {
  if (!rows || rows.length === 0) {
    throw Object.assign(new Error('Nothing to export'), { status: 400 });
  }
  const cols = columns || Object.keys(rows[0]);
  // Sheets takes a matrix of scalars — a Date or JSON column would otherwise
  // serialise as [object Object] in the cell.
  const matrix = [cols].concat(
    rows.map(row => cols.map(col => {
      const val = row[col];
      if (val === null || val === undefined) return '';
      if (val instanceof Date) return val.toISOString();
      return typeof val === 'object' ? JSON.stringify(val) : val;
    }))
  );
  return batchWrite(sheetName, matrix);
}

/**
 * Export rows to Google Drive as a CSV file.
 * @param {Array<object>} rows
 * @param {string} filename — name shown in Drive (.csv appended when absent)
 * @param {Array<string>} columns — optional column subset
 * @returns {Promise<object>} { id, name, webViewLink, webContentLink, size }
 */
export async function exportToDrive(rows, filename, columns = null) {
  if (!rows || rows.length === 0) {
    throw Object.assign(new Error('Nothing to export'), { status: 400 });
  }
  const name = filename.toLowerCase().endsWith('.csv') ? filename : filename + '.csv';
  return uploadFile(Buffer.from(toCSV(rows, columns), 'utf-8'), name, 'text/csv');
}

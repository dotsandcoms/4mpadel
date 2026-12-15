import FileSaver from 'file-saver';
import { buildLicenseSalesWorkbook } from '../../utils/licenseSalesExport.js';

const { saveAs } = FileSaver;

export async function downloadLicenseSalesWorkbook(report, { filename, isCurrent = () => true } = {}) {
  if (!isCurrent()) return false;
  const buffer = await buildLicenseSalesWorkbook(report).xlsx.writeBuffer();
  if (!isCurrent()) return false;
  const name = filename ?? `4M-federation-license-sales-${report.from}-to-${report.to}${report.license_year ? `-licenses-${report.license_year}` : ''}.xlsx`;
  saveAs(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
  return true;
}

"""
Processes uploaded JSON into structured table data
for both Direct Bill and Agency Bill formats.
"""

import json


def load_json(file_path):
    with open(file_path, 'r', encoding='utf-8') as f:
        return json.load(f)


def process_json(data, bill_type):
    """
    Route to correct processor based on bill type.
    Returns (field_names, rows) where field_names includes "Field Name" as first element.
    """
    if bill_type == 'direct':
        return _process_direct_bill(data)
    elif bill_type == 'agency':
        return _process_agency_bill(data)
    else:
        raise ValueError(f"Unknown bill type: {bill_type}")


def _process_direct_bill(data):
    field_names = [
        "Field Name",
        "CarrierStatement.CarrierName",
        "CarrierStatement.AccountingDate",
        "CarrierStatement.EffectiveDate",
        "StatementDetail.ContractNumber",
        "StatementDetail.CommissionAmount",
        "StatementDetail.CommissionRate",
        "StatementDetail.GrossAmount",
        "StatementDetails.ItemNumber",
        "StatementDetail.LineOfBusinessCode",
        "StatementDetail.NameOf",
        "StatementDetail.PolicyEffectiveDate",
        "StatementDetail.PolicyExpirationDate",
        "StatementDetail.PolicyNumber",
        "StatementDetail.SubPolicyNumber",
        "StatementDetail.PlanTypeCode",
        "StatementDetail.SecondaryPolicyDate",
        "StatementDetail.TransactionEffectiveDate",
        "StatementDetails.TransactionTypeCode",
        "StatementDetail.CommissionRateUnits",
        "StatementDetail.CommissionRatePerUnit",
        "StatementDetail.CorporateEntityName",
        "StatementDetails.CommissionSplitPercentage",
        "StatementDetails.PageNumber",
        "DirectBillSummary.TotalCommissionAmount",
        "DirectBillSummary.TotalGrossAmount",
        "DirectBillSummary.DepositAmount",
    ]

    rows = []

    carrier = data.get("CarrierStatement", {})
    summary = data.get("DirectBillSummary", {})

    carrier_name = carrier.get("CarrierName", "<not found>")
    accounting_date = carrier.get("AccountingDate", "<not found>")
    effective_date = carrier.get("EffectiveDate", "<not found>")

    total_comm = summary.get("TotalCommissionAmount", "<not found>")
    total_gross = summary.get("TotalGrossAmount", "<not found>")
    deposit = summary.get("DepositAmount", "<not found>")

    for detail in carrier.get("StatementDetails", []):
        row = [
            _safe(carrier_name),
            _safe(accounting_date),
            _safe(effective_date),
            _safe(detail.get("ContractNumber")),
            _safe(detail.get("CommissionAmount")),
            _safe(detail.get("CommissionRate")),
            _safe(detail.get("GrossAmount")),
            _safe(detail.get("ItemNumber")),
            _safe(detail.get("LineOfBusinessCode")),
            _safe(detail.get("NameOf")),
            _safe(detail.get("PolicyEffectiveDate")),
            _safe(detail.get("PolicyExpirationDate")),
            _safe(detail.get("PolicyNumber")),
            _safe(detail.get("SubPolicyNumber")),
            _safe(detail.get("PlanTypeCode")),
            _safe(detail.get("SecondaryPolicyDate")),
            _safe(detail.get("TransactionEffectiveDate")),
            _safe(detail.get("TransactionTypeCode")),
            _safe(detail.get("CommissionRateUnits")),
            _safe(detail.get("CommissionRatePerUnit")),
            _safe(detail.get("CorporateEntityName")),
            _safe(detail.get("CommissionSplitPercentage")),
            _safe(detail.get("PageNumber")),
            _safe(total_comm),
            _safe(total_gross),
            _safe(deposit),
        ]
        rows.append(row)

    return field_names, rows


def _process_agency_bill(data):
    field_names = [
        "Field Name",
        "CarrierStatement.ContractNumber",
        "StatementDetails.LineID",
        "StatementDetails.PolicyEffectiveDate",
        "StatementDetails.PolicyExpirationDate",
        "StatementDetails.LineOfBusinessCode",
        "StatementDetails.PolicyNumber",
        "StatementDetails.CommissionAmount",
        "StatementDetails.CommissionRate",
        "StatementDetails.TransactionEffectiveDate",
        "StatementDetails.PayableDueAmount",
        "StatementDetails.PremiumAmount",
        "CarrierStatement.CreatedDate",
        "StatementDetails.DueDate",
        "StatementDetails.InsuredName",
        "CarrierStatement.CarrierName",
        "Statement.Details.TaxFeeSurchargeAmount",
        "StatementDetails.TransactionTypeCode",
        "StatementSummary.TotalCommissionAmount",
        "StatementSummary.TotalPremiumAmount",
        "StatementSummary.TotalPayableDueAmount",
        "StatementSummary.PayableDueDate",
        "StatementDetail.ItemNumber",
        "StatementDetail.PageNumber",
    ]

    rows = []

    carrier = data.get("CarrierStatement", {})
    summary = data.get("StatementSummary", {})

    contract_num = carrier.get("ContractNumber", "<not found>")
    created_date = carrier.get("CreatedDate", "<not found>")
    carrier_name = carrier.get("CarrierName", "<not found>")

    total_comm = summary.get("TotalCommissionAmount", "<not found>")
    total_prem = summary.get("TotalPremiumAmount", "<not found>")
    total_pay = summary.get("TotalPayableDueAmount", "<not found>")
    pay_date = summary.get("PayableDueDate", "<not found>")

    for detail in carrier.get("StatementDetails", []):
        row = [
            _safe(detail.get("ContractNumber", contract_num)),
            _safe(detail.get("LineID")),
            _safe(detail.get("PolicyEffectiveDate")),
            _safe(detail.get("PolicyExpirationDate")),
            _safe(detail.get("LineOfBusinessCode")),
            _safe(detail.get("PolicyNumber")),
            _safe(detail.get("CommissionAmount")),
            _safe(detail.get("CommissionRate")),
            _safe(detail.get("TransactionEffectiveDate")),
            _safe(detail.get("PayableDueAmount")),
            _safe(detail.get("PremiumAmount")),
            _safe(created_date),
            _safe(detail.get("DueDate")),
            _safe(detail.get("InsuredName")),
            _safe(carrier_name),
            _safe(detail.get("TaxFeeSurchargeAmount")),
            _safe(detail.get("TransactionTypeCode")),
            _safe(total_comm),
            _safe(total_prem),
            _safe(total_pay),
            _safe(pay_date),
            _safe(detail.get("ItemNumber")),
            _safe(detail.get("PageNumber")),
        ]
        rows.append(row)

    return field_names, rows


def _safe(val):
    """Return string value or '<not found>'."""
    if val is None or val == "":
        return "<not found>"
    return str(val)
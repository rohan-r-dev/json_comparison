import os

print("=" * 60)
print("DIAGNOSTIC")
print("=" * 60)

cwd = os.getcwd()
print(f"\n1. Current directory:\n   {cwd}")

templates_dir = os.path.join(cwd, 'templates')
index_path = os.path.join(templates_dir, 'index.html')

print(f"\n2. Looking for:\n   {index_path}")
print(f"   Exists: {os.path.exists(index_path)}")

if os.path.exists(index_path):
    with open(index_path, 'r', encoding='utf-8') as f:
        content = f.read()
    
    has_doc_type = 'doc_type' in content
    has_pdf_json = 'PDF ↔ JSON' in content
    has_document = 'Document' in content
    
    print(f"\n3. File content check:")
    print(f"   Contains 'doc_type': {has_doc_type}")
    print(f"   Contains 'PDF ↔ JSON' (OLD): {has_pdf_json}")
    print(f"   Contains 'Document' (NEW): {has_document}")
    print(f"   File size: {len(content)} bytes")
    print(f"   First 200 chars:\n   {content[:200]}")
else:
    print("\n   ❌ FILE NOT FOUND!")
    print(f"\n   Files in templates/:")
    if os.path.exists(templates_dir):
        for f in os.listdir(templates_dir):
            full = os.path.join(templates_dir, f)
            print(f"   - {f} ({os.path.getsize(full)} bytes)")
    else:
        print("   ❌ templates/ folder doesn't exist!")

print("\n" + "=" * 60)
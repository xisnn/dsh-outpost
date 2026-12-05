"""Read sales.csv in the session workspace and publish a Chinese chart and workbook."""
import csv
from collections import defaultdict
from statistics import mean
import subprocess

from PIL import Image, ImageDraw, ImageFont
import xlsxwriter


def notify(action, value):
    subprocess.run(['rurea-bridge', action, value], check=True)


notify('progress', '正在清洗销售 CSV')
groups = defaultdict(list)
with open('sales.csv', newline='', encoding='utf-8') as source:
    for row in csv.DictReader(source):
        try:
            amount = int(row['金额'])
        except ValueError:
            continue
        groups[row['品类']].append(amount)

image = Image.new('RGB', (640, max(180, 90 + 72 * len(groups))), 'white')
draw = ImageDraw.Draw(image)
font = ImageFont.truetype('/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc', 25)
draw.text((32, 18), '分类销售额', font=font, fill='#29232e')
maximum = max([1] + [abs(sum(values)) for values in groups.values()])
with xlsxwriter.Workbook('summary.xlsx') as workbook:
    sheet = workbook.add_worksheet('分类统计')
    sheet.write_row(0, 0, ['品类', '销售额', '均值'])
    sheet.set_column(0, 2, 14)
    for index, (category, values) in enumerate(groups.items(), 1):
        total = sum(values)
        sheet.write_string(index, 0, category)
        sheet.write_number(index, 1, total)
        sheet.write_number(index, 2, mean(values))
        y = 72 * index
        width = int(abs(total) * 320 / maximum)
        draw.text((32, y), category, font=font, fill='#29232e')
        draw.rectangle((150, y, 150 + width, y + 30), fill='#865b82')
        draw.text((160 + width, y), str(total), font=font, fill='#29232e')

image.save('chart.png')
notify('artifact', '/workspace/summary.xlsx')
notify('artifact', '/workspace/chart.png')
print(f'有效记录 {sum(len(values) for values in groups.values())}，总额 {sum(map(sum, groups.values()))}')

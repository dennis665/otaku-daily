from datetime import datetime

from django import forms
from django.utils import timezone

from .models import Reminder
from .schedule import EARLIEST, LATEST

WEEKDAY_CHOICES = [(str(i), f"週{n}") for i, n in enumerate(Reminder.WEEKDAY_NAMES)]


class ReminderForm(forms.ModelForm):
    days = forms.MultipleChoiceField(label="星期幾", choices=WEEKDAY_CHOICES, required=False,
                                     widget=forms.CheckboxSelectMultiple)

    class Meta:
        model = Reminder
        fields = ["name", "message", "repeat", "date", "time", "enabled"]
        widgets = {
            "name": forms.TextInput(attrs={"placeholder": "例如：吃藥、追新番", "maxlength": 30}),
            "message": forms.Textarea(attrs={"rows": 2, "maxlength": 200, "placeholder": "沒填就用項目名稱"}),
            "repeat": forms.RadioSelect,
            "date": forms.DateInput(format="%Y-%m-%d", attrs={"type": "date"}),
            "time": forms.TimeInput(format="%H:%M", attrs={"type": "time", "min": f"{EARLIEST:%H:%M}", "max": f"{LATEST:%H:%M}"}),
        }
        help_texts = {"message": "收到通知時顯示的文字，沒填就顯示項目名稱"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if self.instance.pk and self.instance.repeat == Reminder.WEEKLY:
            self.initial["days"] = [str(i) for i in self.instance.weekday_list()]
        self.fields["name"].error_messages["required"] = "請輸入項目名稱"
        self.fields["time"].error_messages.update(required="請選擇時間", invalid="時間格式不正確")
        self.fields["date"].error_messages.update(invalid="日期格式不正確")
        self.fields["date"].widget.attrs["min"] = f"{timezone.localdate():%Y-%m-%d}"

    def clean_time(self):
        t = self.cleaned_data["time"].replace(second=0, microsecond=0)
        if not (EARLIEST <= t <= LATEST):
            raise forms.ValidationError(f"時間要在 {EARLIEST:%H:%M}～{LATEST:%H:%M} 之間")
        return t

    def clean(self):
        data = super().clean()
        if data.get("repeat") == Reminder.WEEKLY and not data.get("days"):
            self.add_error("days", "每週提醒至少要選一天")
        if data.get("repeat") == Reminder.ONCE:
            day, t = data.get("date"), data.get("time")
            if not day:
                if "date" not in self.errors:
                    self.add_error("date", "一次性提醒要選日期")
            elif t and timezone.make_aware(datetime.combine(day, t)) <= timezone.now():
                self.add_error("date", "這個時間已經過了，請選之後的日期或時間")
        return data

    def save(self, commit=True):
        r = super().save(commit=False)
        r.weekdays = sum(1 << int(d) for d in self.cleaned_data.get("days") or []) if r.repeat == Reminder.WEEKLY else 0
        if r.repeat != Reminder.ONCE:
            r.date = None
        r.last_sent_for = None   # 時間改了就重新算，設定前已過的時間由 updated_at 擋住
        if commit:
            r.save()
        return r

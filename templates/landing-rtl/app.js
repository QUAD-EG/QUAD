(function () {
  'use strict';
  // Services are data; DOM is built with createElement + textContent (never innerHTML).
  var SERVICES = [
    { title: 'خدمة أولى', text: 'وصف قصير للخدمة الأولى.' },
    { title: 'خدمة ثانية', text: 'وصف قصير للخدمة الثانية.' },
    { title: 'خدمة ثالثة', text: 'وصف قصير للخدمة الثالثة.' }
  ];
  var grid = document.getElementById('services');
  SERVICES.forEach(function (s) {
    var card = document.createElement('article'); card.className = 'card';
    var h = document.createElement('h3'); h.textContent = s.title;
    var p = document.createElement('p'); p.textContent = s.text;
    card.appendChild(h); card.appendChild(p); grid.appendChild(card);
  });
  var form = document.getElementById('form'), msg = document.getElementById('msg');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var name = form.elements.name.value.trim(), phone = form.elements.phone.value.trim();
    if (name.length < 2 || !/^[0-9+\s-]{8,16}$/.test(phone)) { msg.className = 'err'; msg.textContent = 'اكتب الاسم ورقم موبايل صحيح'; return; }
    msg.className = ''; msg.textContent = 'شكراً ' + name + '، هنتواصل معاك قريب.';
    form.reset();
  });
})();
